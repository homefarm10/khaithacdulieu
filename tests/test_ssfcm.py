import copy
import unittest
from unittest.mock import patch

import numpy as np
import pandas as pd
from sklearn.preprocessing import StandardScaler

from SSFCM import SSFCM
from worker import DataService, RequestError


class SSFCMTest(unittest.TestCase):
    def setUp(self):
        self.service = DataService("unused.csv")
        rng = np.random.default_rng(17)
        self.frame = pd.DataFrame({
            "Customer ID": np.arange(12000, 12120),
            "Recency": rng.integers(1, 350, 120),
            "Frequency": rng.integers(1, 30, 120),
            "Monetary": rng.uniform(10, 10000, 120),
            "R_Score": 3, "F_Score": 2, "M_Score": 4,
            "RFM_Score": "324", "Segment": "Ignored",
        })
        self.service.tables["processed"] = self.frame.copy()
        self.request = {
            "action": "cluster_ss", "clusterCount": 3,
            "clusterNames": [" Tiềm năng ", "Trung thành", "Mới"],
            "labels": [{"customerId": 12000, "label": 0},
                       {"customerId": 12051, "label": 1},
                       {"customerId": 12119, "label": 2}],
        }

    def assert_failure(self, request, status):
        with self.assertRaises(RequestError) as error:
            self.service.handle(request)
        self.assertEqual(error.exception.status, status)
        return str(error.exception)

    def test_partial_labels_match_direct_ssfcm_and_paginate_without_segment(self):
        features = StandardScaler().fit_transform(np.log1p(self.frame[["Recency", "Frequency", "Monetary"]]))
        labels = np.full(120, -1)
        labels[[0, 51, 119]] = [0, 1, 2]
        _, _, expected, _ = SSFCM(3, m=2, max_iter=1000, eps=1e-5).fit(features, labels)
        with patch("worker.SSFCM", wraps=SSFCM) as factory:
            meta = self.service.handle(self.request)
            self.service.handle(self.request)
            self.assertEqual(factory.call_count, 2)  # Every explicit run recomputes.
        self.assertEqual(meta["ssClusterCount"], 3)
        self.assertEqual(meta["ssClusterNames"], ["Tiềm năng", "Trung thành", "Mới"])
        result = self.service.tables["ss_clustered"]
        np.testing.assert_array_equal(result.SSFCM_Label, expected)
        np.testing.assert_array_equal(result.SSFCM_Label.iloc[[0, 51, 119]], [0, 1, 2])
        pd.testing.assert_frame_equal(result.drop(columns="SSFCM_Label"), self.frame.drop(columns="Segment"))
        pd.testing.assert_frame_equal(self.service.tables["processed"], self.frame)
        rows = []
        for page in (1, 2, 3):
            data = self.service.handle({"action": "table", "table": "ss_clustered", "page": page})
            self.assertNotIn("Segment", data["columns"])
            self.assertEqual(data["columns"][-1], "SSFCM_Label")
            self.assertEqual(data["ssClusterNames"], meta["ssClusterNames"])
            rows.extend(data["rows"])
        self.assertEqual(len(rows), 120)
        self.assertTrue(all(type(row[-1]) is int and 0 <= row[-1] < 3 for row in rows))
        self.service.tables["processed"]["Segment"] = "Changed, still ignored"
        self.service.handle(self.request)
        np.testing.assert_array_equal(self.service.tables["ss_clustered"].SSFCM_Label, expected)

    def test_all_labeled_returns_supplied_labels_without_fitting(self):
        request = copy.deepcopy(self.request)
        request["labels"] = [{"customerId": 12000 + index, "label": index % 3} for index in range(120)]
        with patch("worker.SSFCM") as factory:
            self.service.handle(request)
            factory.assert_not_called()
        np.testing.assert_array_equal(self.service.tables["ss_clustered"].SSFCM_Label, np.arange(120) % 3)

    def test_invalid_inputs_and_missing_types_do_not_replace_success(self):
        self.service.handle(self.request)
        previous = self.service.tables["ss_clustered"]
        old_meta = self.service.metadata()
        bad_updates = [
            {"clusterCount": value} for value in (None, True, "3", 0, 1, 2.5, 9007199254740992)
        ] + [
            {"clusterNames": value} for value in (None, {}, [], ["A", "B"], ["A", "a ", "C"], ["A", " ", "C"], ["A", 1, "C"])
        ] + [
            {"labels": value} for value in (None, {}, [None], [{"customerId": True, "label": 0}],
                [{"customerId": "12000", "label": 0}], [{"customerId": 99999, "label": 0}],
                [{"customerId": 12000, "label": True}], [{"customerId": 12000, "label": -1}],
                [{"customerId": 12000, "label": 3}], [{"customerId": 12000, "label": 1.5}],
                [{"customerId": 12000, "label": 0}] * 2)
        ]
        for update in bad_updates:
            with self.subTest(update=update):
                self.assert_failure({**self.request, **update}, 400)
                self.assertIs(self.service.tables["ss_clustered"], previous)
                self.assertEqual(self.service.metadata(), old_meta)
        for labels in ([], self.request["labels"][:1], self.request["labels"][:2]):
            message = self.assert_failure({**self.request, "labels": labels}, 422)
            self.assertIn("Cần gán đầy đủ loại nhãn", message)
            self.assertIn("Mới", message)
            self.assertIs(self.service.tables["ss_clustered"], previous)

    def test_count_limit_wrong_sequence_and_failed_fit_publish_nothing(self):
        fresh = DataService("unused.csv")
        with self.assertRaises(RequestError) as error:
            fresh.handle(self.request)
        self.assertEqual(error.exception.status, 409)
        request = {**self.request, "clusterCount": 121, "clusterNames": [str(i) for i in range(121)]}
        self.assertIn("tối đa 120", self.assert_failure(request, 422))
        duplicates = self.frame.copy()
        duplicates[["Recency", "Frequency", "Monetary"]] = 1
        self.service.tables["processed"] = duplicates
        self.assertIn("tối đa 1", self.assert_failure(self.request, 422))
        self.service.tables["processed"] = self.frame
        for failure in (ValueError("bad"), FloatingPointError("bad")):
            with patch("worker.SSFCM", side_effect=failure):
                self.assert_failure(self.request, 422)
            self.assertNotIn("ss_clustered", self.service.tables)
            self.assertIsNone(self.service.ss_cluster_count)

    def test_invalid_model_outputs_preserve_previous_result(self):
        self.service.handle(self.request)
        previous = self.service.tables["ss_clustered"]
        centers = np.ones((3, 3))
        membership = np.zeros((120, 3))
        membership[:, 0] = 1
        membership[51] = [0, 1, 0]
        membership[119] = [0, 0, 1]
        predicted = membership.argmax(axis=1)
        for c, u, y in (
            (np.full((3, 3), np.nan), membership, predicted),
            (centers, np.full((120, 3), np.nan), predicted),
            (centers, membership[:-1], predicted),
            (centers, membership, predicted[:-1]),
            (centers, membership, np.zeros(120, dtype=int)),
            (centers, membership / 2, predicted),
        ):
            with patch("worker.SSFCM") as factory:
                factory.return_value.fit.return_value = c, u, y, 1
                self.assert_failure(self.request, 422)
            self.assertIs(self.service.tables["ss_clustered"], previous)
            self.assertEqual(self.service.ss_cluster_count, 3)

    def test_fcm_and_elbow_results_remain_independent(self):
        self.service.handle({"action": "cluster", "clusterCount": 3})
        self.service.handle({"action": "cluster_auto"})
        fixed = self.service.tables["clustered"].copy()
        automatic = self.service.tables["auto_clustered"].copy()
        elbow = self.service.elbow.copy()
        self.service.handle(self.request)
        pd.testing.assert_frame_equal(self.service.tables["clustered"], fixed)
        pd.testing.assert_frame_equal(self.service.tables["auto_clustered"], automatic)
        self.assertEqual(self.service.elbow, elbow)


if __name__ == "__main__":
    unittest.main()
