# Customer Lab — Phân cụm khách hàng

Giao diện tiếng Việt chạy trên localhost với Node.js / Express. Python thực hiện xử lý RFM và FCM bằng code có sẵn trong dự án.

## Cài đặt trên Windows

Cần Node.js 20 trở lên và Python 3.10 trở lên, có trong PATH. Mở PowerShell tại thư mục dự án:

```powershell
npm install
python -m pip install -r requirements.txt
npm start
```

Mở **http://localhost:3000**. Giữ cửa sổ PowerShell đang chạy; nhấn `Ctrl+C` để dừng server. Server chỉ lắng nghe `127.0.0.1:3000`.

Nếu dùng môi trường Python riêng:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
$env:PYTHON = (Resolve-Path .\.venv\Scripts\python.exe).Path
npm start
```

Nếu PowerShell chặn `npm.ps1` do Execution Policy, dùng `npm.cmd install`, `npm.cmd start`, `npm.cmd test` tương ứng; không cần đổi chính sách hệ thống.

`PYTHON` phải là đường dẫn tới file thực thi Python, không kèm tham số. `npm start` có thể gọi từ thư mục dự án bất kể Python đang dùng môi trường nào.

## Sử dụng

1. Trang đầu hiển thị 8 cột gốc từ `data.csv`. Mỗi trang có tối đa 50 dòng; dùng nút mũi tên hoặc nhập số trang rồi Enter để di chuyển.
2. Nhấn **Phân cụm khách hàng** để làm sạch giao dịch, tính RFM và xem bảng theo khách hàng. Giao diện ẩn cột `Segment` ở mọi bảng: sau xử lý có 8 cột dữ liệu, FCM và tự động có 9 cột dữ liệu, không tính STT. Số cột thống kê chỉ đếm các cột thực tế hiển thị. Dữ liệu nội bộ, API và CSV vẫn giữ cấu trúc hiện tại.
3. Nhấn **Phân cụm bằng FCM** để mở/đóng vùng lựa chọn bên dưới hàng nút; thao tác này chưa chạy phân cụm. Bên trái là nút **Phân cụm mặc định RFM (11 cụm)** để chạy đúng 11 cụm; bên phải hiển thị sẵn ô **Số cụm** và nút **Phân cụm theo số cụm yêu cầu**, không cần nhấn thêm nút tùy chọn. Trên mobile, các phần xếp dọc. Ô nhập ban đầu để trống, nhận số nguyên từ 2 trở lên; có thể nhấn Enter để chạy. Số cụm không được vượt số khách hàng hoặc số điểm RFM khác nhau. Tab **Kết quả FCM** hiển thị lần chạy thành công gần nhất và số cụm đã dùng. Nhấn **Phân cụm tự động** sẽ ẩn toàn bộ khung lựa chọn FCM; có thể mở lại bằng **Phân cụm bằng FCM**.
4. Nút **Phân cụm tự động** bên cạnh dùng Elbow tìm số cụm rồi chạy FCM. Tab **Kết quả tự động** hiển thị kết quả riêng và số cụm Elbow đã chọn bên dưới bảng. Có thể chuyển qua lại bốn bảng bằng thanh chọn; kết quả FCM mặc định/tùy chỉnh và kết quả Elbow được lưu riêng. Cả hai đều bổ sung cột `FCM_Label` vào bảng khách hàng.
5. Nút **Phân cụm bằng SSFCM** nằm cạnh nút FCM. Nhập **Số cụm** → **Tiếp tục**, nhập tên từng cụm → **Bắt đầu gán nhãn**. Tên được bỏ khoảng trắng đầu/cuối, phải đầy đủ và không trùng nhau khi so sánh không phân biệt hoa thường. Sau khi xác nhận, số cụm và tên được cố định đến khi tải lại trang; không có nút thiết lập lại hoặc tự xóa nhãn.
6. Trong chế độ SSFCM, bảng RFM thêm cột **Chọn nhãn bán giám sát** cố định bên phải. Chọn tên cụm trong dropdown của từng khách hàng; có thể để **Chưa gán nhãn** cho các dòng còn lại. Lựa chọn gắn với `Customer ID`, giữ nguyên khi phân trang và chuyển giữa các chế độ. Phía trên bảng hiển thị số khách hàng đã được gán cho từng cụm.
7. Nhấn **Chạy phân cụm SSFCM**. Mỗi loại nhãn phải có ít nhất một khách hàng được gán trên toàn bộ các trang; nếu thiếu, ứng dụng báo **Cần gán đầy đủ loại nhãn. Còn thiếu: …** và không chạy thuật toán. Kết quả thêm cột số `SSFCM_Label` trước cột dropdown ngay trong bảng hiện tại, không thêm tab. Chú thích dưới bảng ánh xạ **0: tên cụm thứ nhất; 1: tên cụm thứ hai; …**. Sửa một dropdown sẽ ẩn kết quả dự đoán cũ đến lần chạy lại, giữ mọi lựa chọn khác. Nhấn FCM hoặc tự động sẽ đóng khung SSFCM; mở lại SSFCM sẽ khôi phục cấu hình, nhãn và trang đang gán.

Bản nháp SSFCM chỉ nằm trong bộ nhớ trang: tải lại trang sẽ bắt đầu lại phần nhập số cụm, tên và chọn nhãn. Kết quả phía Python vẫn ở trong phiên server, nhưng giao diện không tự khôi phục bản nháp từ kết quả đó. SSFCM không dùng `Segment` hoặc tạo nhãn giám sát ngẫu nhiên. Việc ẩn `Segment` trên giao diện không thay đổi dữ liệu phân cụm hoặc các nhãn kết quả.

`Segment` là nhóm theo quy tắc RFM. `FCM_Label` là nhãn nguyên từ **0**, lấy trực tiếp từ `FCM.predict()`, không đổi tên theo Segment. FCM dùng `log1p` và `StandardScaler` trên Recency/Frequency/Monetary, `m=1.5`, mặc định đúng 11 cụm hoặc số cụm người dùng nhập, seed 42, tối đa 1000 vòng lặp và epsilon 1e-5. Số cụm không còn phụ thuộc số Segment xuất hiện trong dữ liệu. Nếu không đủ dữ liệu cho 11 cụm, ứng dụng báo lỗi và không tự giảm số cụm. Số cụm hiển thị là số cụm yêu cầu mô hình dùng; số nhãn khác nhau thực tế có thể ít hơn nếu có cụm không nhận nhãn dự đoán.

**Phân cụm tự động** dùng cùng dữ liệu chuẩn hóa, với `m=2`, seed 42, tối đa 1000 vòng và epsilon 1e-5. Hàm `find_fcm_elbow(data, k_min=2, k_max=15, m=2, max_iters=1000, eps=1e-5)` trong `Elbow.py` thử k từ 2 đến `min(15, số khách hàng − 1, số điểm RFM khác nhau)`. Hàm gọi trực tiếp `FCM(...).fit(data)`, cập nhật lại tâm theo ma trận thành viên cuối rồi tính `Jm = Σ Uᵢⱼᵐ × ‖xᵢ − vⱼ‖²`. Sau khi chuẩn hóa hai trục về [0, 1], chọn điểm nội bộ có khoảng cách tuyệt đối lớn nhất tới đường nối hai đầu; khi hòa chọn k nhỏ hơn. Đây là lựa chọn theo heuristic Elbow, không đảm bảo một số cụm tối ưu duy nhất cho mọi dữ liệu.

Hàm trả `(best_k, results, model)`: `results` là DataFrame gồm các cột `k`, `FCM objective (J_m)`, `Elbow distance`; `model` là mô hình FCM đã fit tại k được chọn, được tái sử dụng để gán nhãn. Không tạo lớp kế thừa hoặc lớp kết quả; `FCM.py` và `SSFCM.py` được giữ nguyên. Module không vẽ biểu đồ hoặc chạy phân cụm khi import.

`Elbow.py` chỉ định nghĩa hàm; không có phần chạy thử, in bảng hoặc vẽ biểu đồ. Bảng đánh giá được trả về để backend sử dụng nội bộ; giao diện chỉ hiển thị bảng khách hàng phân cụm và số cụm đã chọn.

Elbow cần ít nhất ba giá trị k hợp lệ (ví dụ 2, 3, 4). Nếu dữ liệu quá ít hoặc quá ít điểm khác nhau, đường cong phẳng/gần thẳng (khoảng cách lớn nhất không quá `1e-6`), hoặc FCM lỗi số học/sinh kết quả không hữu hạn, ứng dụng báo HTTP 422 kèm lý do và không lưu kết quả dở dang. Không tự chọn 1 cụm thay thế.

**SSFCM** dùng cùng chuẩn hóa RFM và lớp `SSFCM` có sẵn, với `m=2`, seed 42, tối đa 1000 vòng, epsilon `1e-5`. Worker tạo vector nhãn theo đúng thứ tự khách hàng, dùng `-1` cho dòng chưa được chọn. Khi còn dữ liệu chưa gán, gọi `SSFCM.fit(features, labels)` và kiểm tra kích thước, tâm cụm/ma trận thành viên hữu hạn, tổng thành viên mỗi dòng bằng 1 và các nhãn đã gán được giữ đúng. Nếu mọi khách hàng đều có nhãn, trả trực tiếp các mã đã chọn, tránh phép tính tâm không xác định của thuật toán khi toàn bộ ma trận thành viên đã cố định. Mỗi lần nhấn chạy SSFCM đều tính lại và chỉ lưu kết quả sau khi thành công; không thay đổi `SSFCM.py`.

Ứng dụng dùng cố định `data.csv` cạnh `server.js`. Bảng gốc giữ giá trị dạng chuỗi, kể cả ô trống và mã sản phẩm. Kết quả lưu trong bộ nhớ tiến trình Python; khởi động lại server hoặc Python sẽ đặt lại phiên. FCM chỉ dùng lại kết quả khi số cụm yêu cầu trùng lần thành công gần nhất; đổi số cụm sẽ tính lại và thay kết quả trong cùng tab. Yêu cầu không hợp lệ hoặc tính toán lỗi HTTP 422 giữ nguyên kết quả thành công trước đó; nếu worker dừng hoặc quá hạn thì phiên được đặt lại. Kết quả Elbow được lưu riêng và dùng lại khi nhấn nút tự động. Web không ghi đè `rfm_data.csv`; gọi `xulydulieu(path)` từ code Python cũ vẫn ghi file như trước.

## API và cấu trúc

- `GET /api/table?table=raw|processed|clustered|auto_clustered|ss_clustered&page=1`: trả `columns`, `rows` (mảng giá trị theo thứ tự cột), `total`, `page`, `pageSize=50`, `totalPages` và metadata `available`, `counts`, `clusterCount`, `autoClusterCount`, `elbow`, `rfmClusterLimit`, `ssClusterCount`, `ssClusterNames`. `rfmClusterLimit` là số cụm tối đa theo số khách hàng/số điểm RFM khác nhau, null trước khi xử lý RFM. `ssClusterCount` và `ssClusterNames` là null trước lần SSFCM thành công đầu tiên. Bảng `ss_clustered` không có `Segment`, có thêm `SSFCM_Label`; dropdown được giao diện tạo riêng.
- `POST /api/process`: tính bảng RFM, trả metadata.
- `POST /api/cluster`: không có body hoặc JSON `{}` dùng đúng 11 cụm; JSON `{"clusterCount": 5}` dùng số cụm yêu cầu (gửi `Content-Type: application/json`). Trả metadata, trong đó `clusterCount` là số cụm của lần chạy thành công gần nhất. Trả HTTP 400 nếu JSON/body không hợp lệ, số cụm sai kiểu hoặc không phải số nguyên an toàn từ 2 trở lên; HTTP 409 nếu chưa xử lý RFM; HTTP 422 nếu số cụm vượt số khách hàng/số điểm RFM khác nhau hoặc tính toán lỗi. Kiểm tra số cụm tại cả API và worker; chỉ thay bảng `clustered` và `clusterCount` sau khi tính thành công.
- `POST /api/cluster/auto`: chạy Elbow + FCM, trả metadata. `autoClusterCount` là số cụm đã chọn; `elbow` gồm `kValues`, `objectives`, `warning` (luôn null khi thành công). `autoClusterCount` và `elbow` là null trước khi chạy tự động. Trả HTTP 409 nếu chưa xử lý RFM, HTTP 422 kèm lý do nếu không tìm được Elbow hoặc tính toán lỗi; không lưu kết quả dở dang.
- `POST /api/cluster/ss`: nhận JSON tối đa **2 MB**, trả metadata. `clusterCount` là số nguyên an toàn từ 2; `clusterNames` gồm đúng số tên cụm; `labels` chỉ chứa các khách hàng đã chọn nhãn, mỗi phần tử có `customerId` dạng số nguyên an toàn và `label` trong `[0, clusterCount - 1]`. Node kiểm tra cấu trúc, worker kiểm tra lại tên, giới hạn cụm, Customer ID tồn tại/không lặp, mã nhãn và đủ mọi loại nhãn. Trả HTTP 400 khi đầu vào sai, 409 khi chưa có RFM, 422 khi thiếu loại nhãn/vượt giới hạn cụm/tính toán lỗi, 413 khi body vượt 2 MB. Chỉ thay bảng `ss_clustered`, `ssClusterCount`, `ssClusterNames` khi thành công; không thay bảng RFM/FCM/Elbow hoặc ghi CSV.

Ví dụ body cho SSFCM (Customer ID phải tồn tại trong dữ liệu đã xử lý):

```json
{
  "clusterCount": 2,
  "clusterNames": ["Tiềm năng", "Trung thành"],
  "labels": [
    {"customerId": 12346, "label": 0},
    {"customerId": 12347, "label": 1}
  ]
}
```

Node.js gọi `worker.py` bằng `spawn` không qua shell. Giao tiếp JSON theo dòng trên stdout; log Python đi ra stderr. Chỉ một yêu cầu Python chạy tại một thời điểm; yêu cầu trùng lúc trả HTTP 409. Mỗi yêu cầu có giới hạn 5 phút; quá hạn sẽ dừng worker và đặt lại phiên. Các file Python phân tích sẵn có không cần chạy thủ công trước khi mở web.

## Kiểm tra và xử lý lỗi

```powershell
npm test
```

Kiểm thử API, phân trang, luồng RFM/FCM, Elbow và SSFCM; đối chiếu SSFCM với lớp có sẵn; kiểm tra tên/Customer ID/mã nhãn sai, thiếu loại nhãn, gán toàn bộ khách hàng, giới hạn body, kết quả lưu riêng, lỗi tính toán và phục hồi worker. Để kiểm tra FCM/Elbow bằng dữ liệu thật trong dự án:

```powershell
node tests/verify-real-data.js
```

Kiểm tra thao tác trên trình duyệt desktop và mobile bằng Chrome/Edge đã cài (Node.js 22 trở lên, không tải trình duyệt mới):

```powershell
node tests/browser-smoke.js
```

Có thể đặt `BROWSER_PATH` tới file thực thi Chrome/Edge nếu dùng đường dẫn khác. Kiểm tra trình duyệt bao gồm FCM/Elbow, thiết lập SSFCM, gán nhãn nhiều trang, thông báo thiếu loại nhãn, giữ bản nháp khi chuyển chế độ, kết quả/chú thích và tải lại trang. Ảnh kiểm tra nằm tại `.preview/desktop.png`, `.preview/mobile.png`, `.preview/ssfcm-desktop.png` và `.preview/ssfcm-mobile.png`.

Nếu không mở được web, kiểm tra cửa sổ server và cổng 3000. Nếu Python lỗi, cài thư viện bằng đúng Python được chọn trong `PYTHON`. Chi tiết lỗi xuất ở cửa sổ server; giao diện có nút thử lại. Không có file dữ liệu nào được phục vụ trực tiếp qua thư mục public.
