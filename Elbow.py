"""Select an FCM cluster count using the Elbow method."""
import numpy as np
import pandas as pd
from scipy.spatial.distance import cdist

from FCM import FCM


def find_fcm_elbow(data, k_min=2, k_max=15, m=2, max_iters=1000, eps=1e-5):
    """Select the largest normalized distance from the objective curve's chord."""
    data = np.asarray(data, dtype=float)
    if data.ndim != 2 or not np.isfinite(data).all():
        raise ValueError("Expected a finite 2D data matrix.")
    if m <= 1:
        raise ValueError("m must be greater than 1.")
    max_valid_k = min(len(data) - 1, len(np.unique(data, axis=0)))
    k_max = min(k_max, max_valid_k)
    if k_min < 2 or k_max - k_min < 2:
        raise ValueError("Elbow needs at least 3 valid k values (e.g. 2, 3, 4).")

    models, costs = {}, []
    for k in range(k_min, k_max + 1):
        model = FCM(k, m=m, max_iters=max_iters, eps=eps).fit(data)
        # Align centers with final memberships before computing J_m.
        model.V = model.calculate_V(data)
        squared_distances = cdist(data, model.V, metric="sqeuclidean")
        objective = np.sum((model.U ** m) * squared_distances)
        if not np.isfinite(objective):
            raise ValueError(f"Non-finite FCM objective at k={k}.")
        models[k] = model
        costs.append(float(objective))

    ks = np.arange(k_min, k_max + 1)
    costs = np.asarray(costs)
    scale = np.ptp(costs)
    if scale <= np.finfo(float).eps * max(1.0, np.abs(costs).max()):
        raise ValueError("Flat objective curve: no identifiable elbow.")
    x = (ks - ks[0]) / (ks[-1] - ks[0])
    y = (costs - costs.min()) / scale
    chord = y[0] + (y[-1] - y[0]) * x
    distances = np.abs(y - chord) / np.sqrt(1 + (y[-1] - y[0]) ** 2)
    if distances[1:-1].max() <= 1e-6:
        raise ValueError("Nearly straight objective curve: no clear elbow.")
    best_index = 1 + np.argmax(distances[1:-1])
    best_k = int(ks[best_index])
    results = pd.DataFrame({
        "k": ks, "FCM objective (J_m)": costs, "Elbow distance": distances,
    })
    return best_k, results, models[best_k]
