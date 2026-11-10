import unittest
from unittest.mock import patch

import numpy as np
from scipy.spatial.distance import cdist

from Elbow import find_fcm_elbow
from FCM import FCM


class ElbowTest(unittest.TestCase):
    @staticmethod
    def sample_data(n=20):
        return np.random.default_rng(42).normal(size=(n, 2))

    @staticmethod
    def initialize_model(model, data):
        model.U = np.zeros((len(data), model.c))
        model.U[:, 0] = 1
        return model

    @staticmethod
    def distances_for_costs(costs):
        values = iter(costs)

        def distances(data, centers, metric):
            result = np.zeros((len(data), len(centers)))
            result[0, 0] = next(values)
            return result

        return distances

    def test_separated_groups_direct_fcm_and_reused_model(self):
        rng = np.random.default_rng(42)
        data = np.vstack([rng.normal(center, .08, (40, 2)) for center in [(-8, -8), (0, 8), (8, -8)]])
        fitted = {}

        def fit(model, features):
            original_fit(model, features)
            fitted[model.c] = model
            return model

        original_fit = FCM.fit
        with patch.object(FCM, "fit", autospec=True, side_effect=fit) as fit_mock:
            best_k, results, model = find_fcm_elbow(data, k_max=8)
            self.assertEqual(fit_mock.call_count, 7)
        self.assertEqual(best_k, 3)
        self.assertIs(type(model), FCM)
        self.assertIs(model, fitted[best_k])
        self.assertEqual(model.m, 2)
        self.assertEqual(list(results.columns), ["k", "FCM objective (J_m)", "Elbow distance"])
        self.assertEqual(results["k"].tolist(), list(range(2, 9)))
        self.assertEqual(model.U.shape, (len(data), best_k))
        self.assertTrue(np.isfinite(model.U).all())
        self.assertTrue(np.isfinite(model.V).all())
        np.testing.assert_allclose(model.U.sum(axis=1), 1)
        np.testing.assert_allclose(model.V, model.calculate_V(data))
        expected = np.sum(model.U ** model.m * cdist(data, model.V, metric="sqeuclidean"))
        self.assertAlmostEqual(results.loc[results["k"] == best_k, "FCM objective (J_m)"].iloc[0], expected)
        self.assertTrue(np.isfinite(results.to_numpy()).all())
        self.assertEqual(results["Elbow distance"].iloc[0], 0)
        self.assertEqual(results["Elbow distance"].iloc[-1], 0)
        labels = model.predict(model.U)
        self.assertEqual(len(np.unique(labels)), 3)
        for offset in (0, 40, 80):
            self.assertEqual(len(np.unique(labels[offset:offset + 40])), 1)
        repeated = find_fcm_elbow(data, k_max=8)
        np.testing.assert_array_equal(model.U, repeated[2].U)

    def test_insufficient_samples_or_distinct_points(self):
        for data in (np.array([[3., 5.]]), np.zeros((10, 2)),
                     np.array([[0., 0.], [4., 4.]]),
                     np.tile([[0., 0.], [4., 4.]], (5, 1)),
                     self.sample_data(4)):
            with self.subTest(shape=data.shape):
                with patch.object(FCM, "fit") as fit:
                    with self.assertRaisesRegex(ValueError, "3 valid k values"):
                        find_fcm_elbow(data)
                    fit.assert_not_called()

    def test_candidate_limits_by_sample_count_and_unique_points(self):
        for data, expected in ((self.sample_data(5), [2, 3, 4]),
                               (np.tile(self.sample_data(4), (3, 1)), [2, 3, 4])):
            with patch.object(FCM, "fit", autospec=True, side_effect=self.initialize_model):
                with patch("Elbow.cdist", side_effect=self.distances_for_costs([8., 2., 0.])):
                    _, results, _ = find_fcm_elbow(data)
            self.assertEqual(results["k"].tolist(), expected)

    def test_flat_and_nearly_straight_curves_raise(self):
        for costs, message in (([4., 4., 4.], "Flat objective"),
                               ([4., 3., 2.], "Nearly straight"),
                               ([4., 3.000001, 2.], "Nearly straight")):
            with patch.object(FCM, "fit", autospec=True, side_effect=self.initialize_model):
                with patch("Elbow.cdist", side_effect=self.distances_for_costs(costs)):
                    with self.assertRaisesRegex(ValueError, message):
                        find_fcm_elbow(self.sample_data(), k_max=4)

    def test_absolute_distance_above_chord_and_tie(self):
        for costs, expected_k in (([4., 2.5, 2., 1.], 3),
                                  ([4., 3.9, 2., 1.], 3),
                                  ([0., 1., 1., 0.], 3)):
            with patch.object(FCM, "fit", autospec=True, side_effect=self.initialize_model):
                with patch("Elbow.cdist", side_effect=self.distances_for_costs(costs)):
                    best_k, results, _ = find_fcm_elbow(self.sample_data(), k_max=5)
            self.assertEqual(best_k, expected_k)
            self.assertEqual(best_k, int(results.iloc[1:-1].sort_values("Elbow distance", ascending=False, kind="stable").iloc[0]["k"]))

    def test_rejects_invalid_input_and_parameters(self):
        for data in ([], [[np.nan]], [[np.inf]], [1., 2.], np.empty((2, 0))):
            with self.assertRaises(ValueError):
                find_fcm_elbow(data)
        for kwargs in ({"k_min": 1}, {"k_min": True}, {"k_max": 3},
                       {"k_min": 5, "k_max": 4}, {"m": 1}):
            with self.subTest(kwargs=kwargs):
                with self.assertRaises(ValueError):
                    find_fcm_elbow(self.sample_data(), **kwargs)

    def test_nonfinite_memberships_centers_and_objective_raise(self):
        data = self.sample_data()
        for component in ("U", "V", "objective"):
            def fit(model, features):
                self.initialize_model(model, features)
                if component == "U":
                    model.U[:] = np.nan
                return model

            with patch.object(FCM, "fit", autospec=True, side_effect=fit):
                with patch.object(FCM, "calculate_V", return_value=np.full((2, 2), np.nan) if component == "V" else np.zeros((2, 2))):
                    with patch("Elbow.cdist", wraps=cdist) as distances:
                        if component == "objective":
                            distances.return_value = np.full((len(data), 2), np.nan)
                        with self.assertRaisesRegex(ValueError, "Non-finite FCM objective at k=2"):
                            find_fcm_elbow(data)

    def test_numerical_failure_propagates_to_caller(self):
        with patch.object(FCM, "fit", side_effect=FloatingPointError("divide by zero")):
            with self.assertRaisesRegex(FloatingPointError, "divide by zero"):
                find_fcm_elbow(self.sample_data())


if __name__ == "__main__":
    unittest.main()
