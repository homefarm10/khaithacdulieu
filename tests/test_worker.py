import contextlib
import csv
import io
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import pandas as pd
from sklearn.preprocessing import StandardScaler

from worker import DataService, RequestError
from xulydl import xulydulieu
from FCM import FCM
from Elbow import find_fcm_elbow


class WorkerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.path = Path(cls.temp.name) / "data.csv"
        with cls.path.open("w", newline="", encoding="utf-8") as output:
            writer = csv.writer(output)
            writer.writerow(["Invoice", "StockCode", "Description", "Quantity", "InvoiceDate", "Price", "Customer ID", "Country"])
            for i in range(120):
                for j in range(1 + i % 9):
                    writer.writerow([f"I{i}-{j}", "001A", 'Product, "demo"', 1 + i % 17,
                                     f"2011-{1 + i % 12:02d}-{1 + j:02d} 10:00", 1.25 + i, 12000 + i, "United Kingdom"])
            writer.writerow(["C1", "002", "Cancelled", 1, "2011-01-01 10:00", 2, 99001, "UK"])
            writer.writerow(["I2", "003", "Missing customer", 1, "2011-01-01 10:00", 2, "", "UK"])
            writer.writerow(["I3", "004", "Negative quantity", -1, "2011-01-01 10:00", 2, 99002, "UK"])
            writer.writerow(["I4", "005", "Zero price", 1, "2011-01-01 10:00", 0, 99003, "UK"])

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def test_raw_pagination_preserves_every_cell(self):
        service = DataService(self.path)
        expected = pd.read_csv(self.path, dtype=str, keep_default_na=False)
        first = service.handle({"action": "table"})
        rows = []
        for page in range(1, first["totalPages"] + 1):
            result = service.handle({"action": "table", "page": page})
            rows.extend(result["rows"])
        self.assertEqual(first["columns"], list(expected.columns))
        self.assertEqual(rows, expected.values.tolist())
        self.assertEqual(len(rows), first["total"])
        for page in (0, -1, 1.5, True, first["totalPages"] + 1):
            with self.assertRaises(RequestError):
                service.handle({"action": "table", "page": page})

    def test_rfm_and_fcm_match_existing_functions(self):
        service = DataService(self.path)
        with contextlib.redirect_stdout(io.StringIO()):
            expected = xulydulieu(self.path, save_csv=False)
            service.handle({"action": "process"})
        pd.testing.assert_frame_equal(service.tables["processed"], expected)
        self.assertEqual(len(expected), 120)
        transformed = StandardScaler().fit_transform(np.log1p(expected[["Recency", "Frequency", "Monetary"]]))
        model = FCM(11, m=1.5).fit(transformed)
        self.assertEqual(service.handle({"action": "cluster"})["clusterCount"], 11)
        actual = service.tables["clustered"]
        np.testing.assert_array_equal(actual.FCM_Label, model.predict(model.U))
        pd.testing.assert_frame_equal(actual.drop(columns="FCM_Label"), expected)
        self.assertEqual(actual.FCM_Label.min(), 0)
        service.handle({"action": "process"})
        self.assertIn("clustered", service.tables)

    def test_custom_clustering_replaces_only_latest_result_and_caches_same_count(self):
        service = DataService(self.path)
        with contextlib.redirect_stdout(io.StringIO()):
            service.handle({"action": "process"})
        processed = service.tables["processed"].copy()
        features = StandardScaler().fit_transform(np.log1p(processed[["Recency", "Frequency", "Monetary"]]))
        with patch("worker.FCM", wraps=FCM) as factory:
            for index, count in enumerate((11, 5, 3, 11), 1):
                meta = service.handle({"action": "cluster", "clusterCount": count})
                self.assertEqual(meta["clusterCount"], count)
                self.assertEqual(factory.call_count, index)
                cached = service.tables["clustered"]
                service.handle({"action": "cluster", "clusterCount": count})
                self.assertIs(service.tables["clustered"], cached)
                self.assertEqual(factory.call_count, index)
                expected = FCM(count, m=1.5).fit(features)
                np.testing.assert_array_equal(cached.FCM_Label, expected.predict(expected.U))
                rows = []
                for page in (1, 2, 3):
                    result = service.handle({"action": "table", "table": "clustered", "page": page})
                    self.assertEqual(result["clusterCount"], count)
                    rows.extend(result["rows"])
                self.assertEqual(len(rows), len(processed))
                self.assertTrue(all(0 <= row[-1] < count for row in rows))
        pd.testing.assert_frame_equal(service.tables["processed"], processed)

    def test_invalid_custom_count_and_failed_fit_preserve_previous_result(self):
        service = DataService(self.path)
        with contextlib.redirect_stdout(io.StringIO()):
            service.handle({"action": "process"})
        service.handle({"action": "cluster", "clusterCount": 5})
        previous = service.tables["clustered"]
        for count in (None, "", "5", True, False, [], {}, -1, 0, 1, 2.5, 9007199254740992):
            with self.subTest(count=count), self.assertRaises(RequestError) as error:
                service.handle({"action": "cluster", "clusterCount": count})
            self.assertEqual(error.exception.status, 400)
            self.assertIs(service.tables["clustered"], previous)
            self.assertEqual(service.cluster_count, 5)
        with self.assertRaises(RequestError) as error:
            service.handle({"action": "cluster", "clusterCount": 121})
        self.assertEqual(error.exception.status, 422)
        for failure in (ValueError("invalid"), FloatingPointError("invalid")):
            with patch("worker.FCM", side_effect=failure):
                with self.assertRaises(RequestError) as error:
                    service.handle({"action": "cluster", "clusterCount": 3})
            self.assertEqual(error.exception.status, 422)
            self.assertIs(service.tables["clustered"], previous)
            self.assertEqual(service.cluster_count, 5)
        with patch("worker.FCM") as factory:
            factory.return_value.fit.return_value = FCM(3, m=1.5)
            model = factory.return_value.fit.return_value
            model.U = np.full((120, 3), 1 / 3)
            model.V = np.full((3, 3), np.nan)
            with self.assertRaises(RequestError) as error:
                service.handle({"action": "cluster", "clusterCount": 3})
            self.assertEqual(error.exception.status, 422)
            self.assertIs(service.tables["clustered"], previous)
            self.assertEqual(service.cluster_count, 5)

    def test_fixed_count_checks_unique_points_and_does_not_reduce_default(self):
        service = DataService(self.path)
        with contextlib.redirect_stdout(io.StringIO()):
            service.handle({"action": "process"})
        frame = service.tables["processed"].iloc[:3].copy()
        service.tables["processed"] = frame
        with self.assertRaises(RequestError) as error:
            service.handle({"action": "cluster"})
        self.assertEqual(error.exception.status, 422)
        self.assertIn("11", str(error.exception))
        self.assertNotIn("clustered", service.tables)
        self.assertIsNone(service.cluster_count)
        # Three customers, but only one distinct RFM point.
        for column in ("Recency", "Frequency", "Monetary"):
            frame[column] = frame[column].iloc[0]
        with self.assertRaises(RequestError) as error:
            service.handle({"action": "cluster", "clusterCount": 2})
        self.assertEqual(error.exception.status, 422)
        self.assertIn("tối đa 1", str(error.exception))
        pd.testing.assert_frame_equal(service.tables["processed"], frame)

    def test_missing_data_and_wrong_order(self):
        service = DataService(self.path.parent / "absent.csv")
        with self.assertRaises(FileNotFoundError):
            service.handle({"action": "table"})
        with self.assertRaises(RequestError) as error:
            service.handle({"action": "cluster"})
        self.assertEqual(error.exception.status, 409)
        with self.assertRaises(RequestError) as error:
            service.handle({"action": "cluster_auto"})
        self.assertEqual(error.exception.status, 409)

    def test_auto_clustering_pagination_and_independent_cache(self):
        service = DataService(self.path)
        with contextlib.redirect_stdout(io.StringIO()):
            service.handle({"action": "process"})
        frame = service.tables["processed"].copy()
        features = StandardScaler().fit_transform(np.log1p(frame[["Recency", "Frequency", "Monetary"]]))
        expected_k, expected_results, expected_model = find_fcm_elbow(features)
        with patch("worker.find_fcm_elbow", wraps=find_fcm_elbow) as find:
            meta = service.handle({"action": "cluster_auto"})
            cached = service.tables["auto_clustered"]
            service.handle({"action": "cluster"})
            original = service.tables["clustered"].copy()
            service.handle({"action": "cluster_auto"})
            self.assertEqual(find.call_count, 1)
            self.assertIs(service.tables["auto_clustered"], cached)
        self.assertEqual(meta["autoClusterCount"], expected_k)
        self.assertEqual(meta["elbow"]["kValues"], list(range(2, 16)))
        self.assertEqual(meta["elbow"]["objectives"], expected_results["FCM objective (J_m)"].tolist())
        self.assertIsNone(meta["elbow"]["warning"])
        self.assertIsNone(meta["clusterCount"])
        np.testing.assert_array_equal(cached.FCM_Label, expected_model.predict(expected_model.U))
        pd.testing.assert_frame_equal(cached.drop(columns="FCM_Label"), frame)
        pd.testing.assert_frame_equal(service.tables["processed"], frame)
        pd.testing.assert_frame_equal(service.tables["clustered"], original)
        rows = []
        for page in (1, 2, 3):
            result = service.handle({"action": "table", "table": "auto_clustered", "page": page})
            rows.extend(result["rows"])
            self.assertEqual(result["autoClusterCount"], meta["autoClusterCount"])
            self.assertEqual(result["elbow"], meta["elbow"])
        self.assertEqual(len(rows), 120)
        self.assertTrue(all(0 <= row[-1] < meta["autoClusterCount"] for row in rows))

    def test_failed_auto_clustering_does_not_publish_partial_result(self):
        service = DataService(self.path)
        with contextlib.redirect_stdout(io.StringIO()):
            service.handle({"action": "process"})
        for failure in (ValueError("invalid"), FloatingPointError("invalid")):
            with patch("worker.find_fcm_elbow", side_effect=failure):
                with self.assertRaises(RequestError) as error:
                    service.handle({"action": "cluster_auto"})
            self.assertEqual(error.exception.status, 422)
            self.assertIn("invalid", str(error.exception))
            self.assertNotIn("auto_clustered", service.tables)
            self.assertIsNone(service.auto_cluster_count)
            self.assertIsNone(service.elbow)
        with patch("worker.find_fcm_elbow") as find:
            model = FCM(2, m=2)
            model.U = np.full((120, 2), .5)
            model.V = np.full((2, 3), np.nan)
            find.return_value = (2, pd.DataFrame(), model)
            with self.assertRaises(RequestError) as error:
                service.handle({"action": "cluster_auto"})
            self.assertEqual(error.exception.status, 422)
            self.assertNotIn("auto_clustered", service.tables)
        service.handle({"action": "cluster_auto"})
        self.assertIn("auto_clustered", service.tables)

    def test_insufficient_data_returns_reason_and_preserves_processed(self):
        service = DataService(self.path)
        with contextlib.redirect_stdout(io.StringIO()):
            service.handle({"action": "process"})
        frame = service.tables["processed"].iloc[:3].copy()
        service.tables["processed"] = frame
        with self.assertRaises(RequestError) as error:
            service.handle({"action": "cluster_auto"})
        self.assertEqual(error.exception.status, 422)
        self.assertIn("3 valid k values", str(error.exception))
        pd.testing.assert_frame_equal(service.tables["processed"], frame)
        self.assertNotIn("auto_clustered", service.tables)
        self.assertIsNone(service.auto_cluster_count)
        self.assertIsNone(service.elbow)

    def test_protocol_and_missing_dependencies(self):
        worker = Path(__file__).resolve().parents[1] / "worker.py"
        result = subprocess.run([sys.executable, "-S", str(worker)], input="", text=True, capture_output=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ModuleNotFoundError", result.stderr)
        self.assertEqual(result.stdout, "")


if __name__ == "__main__":
    unittest.main()
