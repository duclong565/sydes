# Báo cáo đánh giá UI/UX sydes

Ngày 23/12/2026, nhánh `feat/blueprint-theme` (`d8d6263`). Người đánh giá: Claude, tự chạy app. Không sửa code sản phẩm.

## Kết luận

**Nền tảng chạy tốt, nhưng trải nghiệm chưa thân thiện và kết quả chưa đáng tin.** Engine dựng container thật, bắn tải và dọn sạch đúng. Giao diện có phong cách riêng. Tuy vậy, có ba chỗ khiến người dùng tin vào con số sai, và hai chỗ khiến họ mất việc hoặc mất quyền điều khiển.

Nên sửa nhóm P0 trước khi làm lại giao diện: giao diện đẹp hơn sẽ chỉ làm con số sai trông đáng tin hơn.

| Tiêu chí | Điểm | Lý do chính |
|---|---|---|
| Thân thiện | 4/10 | Canvas trống không hướng dẫn, lỗi Docker thô, refresh là mất hết |
| Trực quan | 4/10 | Cạnh chạy hiệu ứng cả khi chưa chạy, kết quả không gắn với sơ đồ |
| Đẹp | 7/10 | Màu node nhất quán, theme có cá tính; chữ phụ nhỏ và mờ |
| Gọn | 5/10 | Lỗi hiện ở 3 nơi, drawer che node, hai cột bên chiếm chỗ khi không dùng |
| Tính năng | 6/10 | Luồng chính chạy trọn; thiếu lưu, undo, so sánh kết quả |

Điểm là nhận định chuyên môn của một người đánh giá, không phải kết quả khảo sát người dùng.

## Đã chạy gì

- Chrome headless ở 1440×900, 1024×768 và 390×844; agent, Vite và Docker thật.
- Chạy trọn `lb-scaling`, `saga-db`, `service-pair`: Run, Run load, đọc kết quả. `saga` chỉ mở xem sơ đồ.
- Vẽ tay, nối cạnh sai luật, xóa, undo, refresh, sửa sơ đồ khi đang chạy.
- Quét accessibility bằng axe; chạy cả hai bộ test.

| Đo được | Kết quả |
|---|---|
| Khởi động `lb-scaling` / `service-pair` | 2,2–2,8 giây |
| Khởi động `saga-db` (có Kafka) | 18 giây, cả hai lần |
| Dừng | 0,5–1,3 giây, `saga-db` không sót container |
| Test engine + agent | 137 đạt, 8 bỏ qua (cần Docker) |
| Test web | 74 đạt, nhưng có 2 lỗi không được bắt |

## P0: con số sai hoặc mất quyền điều khiển

### 1. Sửa sơ đồ khi đang chạy, kết quả vẫn là của cấu hình cũ

Khi stack đang chạy, tôi đổi một service sang latency 500 ms, đổi tên nó và xóa service còn lại. Canvas còn 2 node, Docker vẫn chạy 3 container. Bắn tải lại ra **avg 0,6 ms**, không có cảnh báo nào.

Đổi tên node cũng làm mất badge CPU/RAM, vì metric được ghép theo tên.

![Canvas còn 2 node, bảng metric vẫn có 3 service](lb-4-drift.jpg)

**Đề xuất:** đánh dấu "sơ đồ đã khác bản đang chạy", kèm nút "Áp dụng và chạy lại". Ghép metric theo node id.

### 2. Publish Kafka cộng thêm khoảng nửa giây latency giả

`saga-db` với `latencyMs = 0`, chỉ 20 req/s, cho **avg 528 ms, p95 960 ms**. Người dùng sẽ kết luận kiến trúc Kafka chậm.

Nguyên nhân: `images/microservice/publisher.go:16` không đặt `BatchTimeout`, thư viện kafka-go mặc định đợi tới 1 giây để gom lô, và request phải chờ publish xong. Đã xác nhận trên bản copy: đặt `BatchTimeout` 10 ms thì avg từ 532 ms còn 15 ms.

![saga-db: avg 528,5 ms ở 20 req/s](saga-3-results.jpg)

**Đề xuất:** đặt `BatchTimeout` 10 ms.

### 3. Refresh là mất sơ đồ và mất nút Stop

Refresh khi `lb-scaling` đang chạy: canvas trống, Stop bị khóa, 3 container vẫn sống. Muốn dừng phải dùng API hoặc lệnh Docker.

![Sau refresh: canvas trống, Stop bị khóa](lb-5-refresh.jpg)

**Đề xuất:** lưu sơ đồ vào localStorage; agent có API liệt kê run để UI nối lại.

### 4. Cảnh báo bão hòa báo nhầm

`service-pair`, 1000 req/s, đạt 993: thiếu 0,7% đã tô cam và gắn ⚠, vì điều kiện là `achieved < target`. Trong khi đó, điều đáng nói là latency 1 giây đến từ Edge B thì UI không chỉ ra: bảng chỉ có dòng `edge-a`.

![993/1000 bị đánh dấu bão hòa](pair-3-saturated.jpg)

**Đề xuất:** thêm ngưỡng dung sai (ví dụ 5%), và hiện latency từng chặng trên node hoặc cạnh.

## P1: cản trở người dùng

| # | Vấn đề | Bằng chứng | Đề xuất |
|---|---|---|---|
| 5 | Lần đầu mở không biết làm gì | [Canvas trống](01-empty.jpg), không có gợi ý | Màn hình bắt đầu với các mẫu và 3 bước |
| 6 | Run khi canvas trống ra lỗi Docker | `services must be a mapping` | Khóa Run, nói rõ cần thêm node |
| 7 | Thiếu image phải tự build | [Báo lỗi kèm lệnh](09-no-image.jpg); không có nút hay tiến độ | Kiểm tra môi trường, build trong app |
| 8 | Image k6 chỉ tải khi bắn tải | Khi mạng lỗi, log pull của Docker đổ nguyên vào banner | Kiểm tra và tải trước lúc Run |
| 9 | Cho nối cạnh sai luật | DB → Service nối được; [lỗi gộp 4 ý](05-illegal-run.jpg), không chỉ node | Chặn ngay khi kéo; đánh dấu node lỗi |
| 10 | Node mới chồng lên nhau | [5 node đè nhau](03-five-added.jpg), một node tràn canvas | Kéo thả từ palette, tự tìm chỗ trống |
| 11 | Không có undo; phím Delete không xóa | Chỉ Backspace xóa được, Cmd+Z không có tác dụng | Undo/redo, hỗ trợ cả hai phím |
| 12 | Không so sánh được hai lần chạy | Chỉ giữ kết quả cuối | Lịch sử chạy, so sánh trước/sau |

## P2: trực quan, thẩm mỹ, độ gọn

- **Chuyển động gây hiểu nhầm:** cạnh có chấm chạy ngay cả khi [chưa có gì chạy](06-ex-saga-db.jpg). Chỉ nên chuyển động khi có tải.
- **Mũi tên Worker → Kafka ngược dòng dữ liệu:** đường nối vòng ra sau node, khó đọc. Nên vẽ theo dòng dữ liệu Kafka → Worker và giữ nguyên ngữ nghĩa bên trong.
- **Node đang chọn không được làm nổi:** nhìn canvas không biết Inspector đang sửa node nào.
- **Lỗi lặp 3 lần:** badge, banner và tab Status cùng một câu.
- **Drawer che sơ đồ:** khi mở kết quả, canvas không tự căn lại nên node dưới bị cắt.
- **Warm-up thiếu tiến độ:** 18 giây với [bảng service trống](saga-1-warming.jpg), không biết đang chờ gì.
- **Nhãn kỹ thuật lẫn lộn:** `latencyMs`, `errorRate (0–1)`, `dur`. Cột avg/p95/peak không ghi đơn vị ms.
- **Nút Stop chưa phản hồi:** sau 0,4 giây badge vẫn "Running".
- **Accessibility:** 9–18 phần tử mỗi màn hình không đạt tương phản (4,0–4,3:1, chuẩn 4,5:1); có chữ chỉ 10 px.
- **Màn hình nhỏ:** 1024 px dùng được. Ở [390 px](10-vp-390.jpg), canvas biến mất; nên báo "cần màn hình lớn hơn" thay vì làm bản mobile.

## Điểm nên giữ

- Bảng màu theo loại node, DB hình trụ, theme blueprint.
- Gợi ý cân bằng partition/worker trong Inspector: giải thích hệ quả ngay lúc cấu hình. Đây là mẫu nên nhân rộng.
- Metric trực tiếp trên node, và lỗi thiếu image có kèm lệnh sửa.

## Thứ tự đề xuất

1. **Tin được:** mục 1–4. Phạm vi nhỏ, không phụ thuộc thiết kế mới.
2. **Dùng được:** mục 5–11, lưu và khôi phục.
3. **Làm lại giao diện:** đưa câu hỏi "nghẽn ở đâu?" lên canvas, thêm so sánh lần chạy (mục 12) và nhóm P2. Compose, Status và Logs lùi thành phần chi tiết.

## Giới hạn

- Chưa thử với người dùng thật, Safari, Firefox hay trình đọc màn hình.
- Mỗi lần bắn tải chỉ 5 giây trên một máy: đủ để thấy lỗi, không phải benchmark.
- Hai luồng chạy song song trên cùng máy; các kết luận P0 dựa vào chênh lệch lớn hoặc logic trong code.
- Lần tải nginx và k6 đầu tiên lỗi do mạng tới Docker Hub, không tính là lỗi của app.
- 2 lỗi trong test web: `Drawer.tsx:86` đọc `total.droppedRps` không có trong dữ liệu của test. Lệnh test có thể báo thất bại dù 74 test đạt.
