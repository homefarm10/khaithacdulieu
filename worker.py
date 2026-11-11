"""Persistent JSON-lines bridge. stdout is reserved for protocol responses."""
import contextlib
import json
from pathlib import Path
import sys
import traceback
import unicodedata

import numpy as np
import pandas as pd
from sklearn.preprocessing import StandardScaler
from scipy.spatial.distance import cdist

from FCM import FCM
from SSFCM import SSFCM
from Elbow import find_fcm_elbow
from xulydl import xulydulieu


class RequestError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


class DataService:
    def __init__(self, path):
        self.path = Path(path)
        self.tables = {}
        self.cluster_count = None
        self.auto_cluster_count = None
        self.elbow = None
        self.rfm_cluster_limit = None
        self.ss_cluster_count = None
        self.ss_cluster_names = None

    def metadata(self):
        return {
            "available": list(self.tables),
            "counts": {name: len(frame) for name, frame in self.tables.items()},
            "clusterCount": self.cluster_count,
            "autoClusterCount": self.auto_cluster_count,
            "elbow": self.elbow,
            "rfmClusterLimit": self.rfm_cluster_limit,
            "ssClusterCount": self.ss_cluster_count,
            "ssClusterNames": self.ss_cluster_names,
        }

    def cluster_ss(self, request):
        if "processed" not in self.tables:
            raise RequestError("Hãy xử lý dữ liệu trước khi chạy SSFCM.", 409)
        count = request.get("clusterCount")
        names = request.get("clusterNames")
        assignments = request.get("labels")
        if type(count) is not int or not 2 <= count <= 9007199254740991:
            raise RequestError("Số cụm phải là số nguyên từ 2 trở lên.")
        if (not isinstance(names, list) or len(names) != count
                or any(not isinstance(name, str) or not name.strip() for name in names)):
            raise RequestError("Cần nhập đủ tên cho từng cụm.")
        names = [name.strip() for name in names]
        if len({unicodedata.normalize("NFC", name).lower() for name in names}) != count:
            raise RequestError("Tên các cụm không được trùng nhau.")
        if not isinstance(assignments, list):
            raise RequestError("Danh sách nhãn bán giám sát không hợp lệ.")
        frame = self.tables["processed"]
        limit = min(len(frame), len(frame[["Recency", "Frequency", "Monetary"]].drop_duplicates()))
        if count > limit:
            raise RequestError(f"Dữ liệu chỉ hỗ trợ tối đa {limit} cụm SSFCM.", 422)
        positions = {int(customer_id): index for index, customer_id in enumerate(frame["Customer ID"])}
        labels = np.full(len(frame), -1, dtype=int)
        seen = set()
        for item in assignments:
            if not isinstance(item, dict):
                raise RequestError("Mỗi nhãn phải gồm customerId và label.")
            customer_id, label = item.get("customerId"), item.get("label")
            if (type(customer_id) is not int or abs(customer_id) > 9007199254740991
                    or customer_id not in positions):
                raise RequestError("Customer ID gán nhãn không tồn tại hoặc không hợp lệ.")
            if customer_id in seen:
                raise RequestError("Không được gán lặp Customer ID trong yêu cầu.")
            if type(label) is not int or not 0 <= label < count:
                raise RequestError("Mã nhãn bán giám sát không hợp lệ.")
            seen.add(customer_id)
            labels[positions[customer_id]] = label
        used = set(labels[labels >= 0].tolist())
        missing = [name for index, name in enumerate(names) if index not in used]
        if missing:
            raise RequestError("Cần gán đầy đủ loại nhãn. Còn thiếu: " + "; ".join(missing), 422)
        known = labels >= 0
        if known.all():
            # No prediction is needed; the existing SSFCM centroid update is
            # undefined when every membership is fixed by a supplied label.
            predicted = labels.copy()
        else:
            try:
                with np.errstate(divide="raise", invalid="raise", over="raise"):
                    features = StandardScaler().fit_transform(
                        np.log1p(frame[["Recency", "Frequency", "Monetary"]])
                    )
                    centers, membership, predicted, _ = SSFCM(
                        count, m=2, max_iter=1000, eps=1e-5
                    ).fit(features, labels)
                centers, membership, predicted = map(np.asarray, (centers, membership, predicted))
                if (centers.shape != (count, 3) or membership.shape != (len(frame), count)
                        or predicted.shape != (len(frame),)
                        or not np.isfinite(centers).all() or not np.isfinite(membership).all()
                        or not np.isfinite(predicted).all()
                        or not np.issubdtype(predicted.dtype, np.integer)
                        or (predicted < 0).any() or (predicted >= count).any()
                        or (membership < 0).any()
                        or not np.allclose(membership.sum(axis=1), 1)
                        or not np.array_equal(predicted, membership.argmax(axis=1))
                        or not np.array_equal(predicted[known], labels[known])):
                    raise ValueError("Tâm cụm, ma trận thành viên hoặc nhãn dự đoán không hợp lệ.")
            except (ValueError, TypeError, FloatingPointError, OverflowError) as error:
                raise RequestError("Không thể tính kết quả SSFCM hợp lệ trên dữ liệu này.", 422) from error
        result = frame.drop(columns="Segment", errors="ignore").copy()
        result["SSFCM_Label"] = predicted
        self.tables["ss_clustered"] = result
        self.ss_cluster_count = count
        self.ss_cluster_names = names
        return self.metadata()

    def handle(self, request):
        action = request.get("action")
        if action == "table":
            name = request.get("table", "raw")
            if name not in ("raw", "processed", "clustered", "auto_clustered", "ss_clustered"):
                raise RequestError("Bảng dữ liệu không hợp lệ.")
            page = request.get("page", 1)
            if type(page) is not int or page < 1:
                raise RequestError("Số trang phải là số nguyên dương.")
            if name == "raw" and name not in self.tables:
                # Preserve source text, including empty cells and product codes.
                self.tables["raw"] = pd.read_csv(
                    self.path, dtype=str, keep_default_na=False
                )
            if name not in self.tables:
                raise RequestError("Chưa có dữ liệu cho bước này.", 409)
            frame = self.tables[name]
            pages = max(1, (len(frame) + 49) // 50)
            if page > pages:
                raise RequestError("Trang vượt quá số trang hiện có.")
            rows = json.loads(frame.iloc[(page - 1) * 50:page * 50].to_json(
                orient="values", force_ascii=False, double_precision=15
            ))
            return {
                "table": name, "columns": list(frame.columns), "rows": rows,
                "page": page, "pageSize": 50, "total": len(frame),
                "totalPages": pages, **self.metadata(),
            }
        if action == "process":
            if "processed" not in self.tables:
                frame = xulydulieu(self.path, save_csv=False)
                if frame.empty:
                    raise RequestError("Không còn khách hàng hợp lệ sau khi làm sạch.", 422)
                self.tables["processed"] = frame
                self.rfm_cluster_limit = min(len(frame), len(frame[["Recency", "Frequency", "Monetary"]].drop_duplicates()))
            return self.metadata()
        if action == "cluster_ss":
            return self.cluster_ss(request)
        if action in ("cluster", "cluster_auto"):
            if "processed" not in self.tables:
                raise RequestError("Hãy xử lý dữ liệu trước khi chạy FCM.", 409)
            automatic = action == "cluster_auto"
            table = "auto_clustered" if automatic else "clustered"
            frame = self.tables["processed"]
            if not automatic:
                count = request.get("clusterCount", 11)
                if type(count) is not int or count < 2 or count > 9007199254740991:
                    raise RequestError("Số cụm phải là số nguyên từ 2 trở lên.")
                limit = min(len(frame), len(frame[["Recency", "Frequency", "Monetary"]].drop_duplicates()))
                if count > limit:
                    raise RequestError(
                        f"Không thể chia {count} cụm: dữ liệu chỉ hỗ trợ tối đa {limit} cụm "
                        "theo số khách hàng và số điểm RFM khác nhau.", 422
                    )
            if table not in self.tables or (not automatic and count != self.cluster_count):
                try:
                    features = StandardScaler().fit_transform(
                        np.log1p(frame[["Recency", "Frequency", "Monetary"]])
                    )
                    if automatic:
                        count, elbow_results, model = find_fcm_elbow(features, k_min=2, k_max=15, m=2)
                    else:
                        model = FCM(count, m=1.5).fit(features)
                    if (not np.isfinite(model.U).all()
                            or not np.isfinite(model.V).all()
                            or not np.isfinite(np.sum(
                                model.U ** model.m * cdist(features, model.V, metric="sqeuclidean")
                            ))):
                        raise ValueError("Kết quả FCM không hữu hạn.")
                except (ValueError, FloatingPointError, OverflowError) as error:
                    message = (f"Không thể phân cụm tự động: {error}" if automatic else
                               "Không thể tính kết quả FCM hợp lệ trên dữ liệu này.")
                    raise RequestError(message, 422) from error
                result = frame.copy()
                result["FCM_Label"] = model.predict(model.U)
                self.tables[table] = result
                if automatic:
                    self.auto_cluster_count = int(count)
                    self.elbow = {
                        "kValues": elbow_results["k"].tolist(),
                        "objectives": elbow_results["FCM objective (J_m)"].tolist(),
                        "warning": None,
                    }
                else:
                    self.cluster_count = int(count)
            return self.metadata()
        raise RequestError("Thao tác không hợp lệ.")


def main():
    service = DataService(sys.argv[1] if len(sys.argv) > 1 else "data.csv")
    for line in sys.stdin:
        request = {}
        try:
            request = json.loads(line)
            with contextlib.redirect_stdout(sys.stderr):
                data = service.handle(request)
            response = {"id": request.get("id"), "data": data}
        except Exception as error:
            traceback.print_exc(file=sys.stderr)
            if isinstance(error, RequestError):
                message, status = str(error), error.status
            elif isinstance(error, FileNotFoundError):
                message, status = "Không tìm thấy data.csv. Kiểm tra file trong thư mục dự án.", 500
            else:
                message, status = "Không thể xử lý dữ liệu. Xem chi tiết trong cửa sổ chạy server.", 500
            response = {"id": request.get("id"), "error": message, "status": status}
        print(json.dumps(response, ensure_ascii=False, allow_nan=False), flush=True)


if __name__ == "__main__":
    main()
