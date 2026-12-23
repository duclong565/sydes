# Kết quả đáng tin và không mất quyền điều khiển: thiết kế

Ngày: 2026-12-23 · Nhánh dự kiến: `fix/trustworthy-runs`, tách từ `feat/blueprint-theme` · Trạng thái: chờ duyệt

Nguồn: [báo cáo UI/UX](../../reviews/2026-12-23-ui-ux-audit/README.md), nhóm P0.

## Mục đích

Người dùng sydes phải tin được con số trên màn hình, và luôn dừng được thứ họ đã chạy. Phần này làm trước khi đổi giao diện vì mọi hướng giao diện đều dùng lại dữ liệu và trạng thái ở đây.

**Xong khi:**

1. Không thể bắn tải vào cấu hình cũ mà không biết.
2. `saga-db` với latency 0, 20 req/s cho avg dưới 50 ms.
3. Refresh giữa lúc chạy: sơ đồ còn, nút Stop dùng được.
4. 993/1000 req/s không bị báo bão hòa; `service-pair` với Edge B 1000 ms chỉ đúng Edge B là chỗ chậm.

**Không làm:** giao diện mới, undo, lịch sử nhiều lần chạy, chặn nối sai, khôi phục run khi *agent* khởi động lại (xem Giới hạn).

**Coi là thất bại nếu:** sửa sơ đồ trở nên phiền vì cảnh báo liên tục, hoặc phép đo mới làm sai chính kết quả tải.

## Cách làm đã cân nhắc

| Lỗi | Chọn | Đã loại |
|---|---|---|
| Lệch cấu hình | Báo lệch, khóa bắn tải, một nút chạy lại | Khóa canvas khi chạy: mất vòng sửa-thử. Tự áp dụng mỗi lần sửa: Kafka mất 18 giây mỗi lần |
| Latency Kafka | `BatchTimeout` 10 ms | `BatchSize: 1`: mất gom lô khi tải cao. `Async: true`: nuốt lỗi publish |
| Refresh | localStorage giữ sơ đồ, agent là nguồn đúng về run | Chỉ localStorage: báo sai nếu run đã dừng ở nơi khác. Lưu sơ đồ trên agent: cần thêm cơ chế lưu file |
| Tìm chỗ chậm | Đọc `/metrics` sẵn có của từng service, trước và sau tải | Mở port từng service: đụng port. Đọc trong script k6: lẫn vào số request của tải |

## 1. Báo lệch giữa sơ đồ và bản đang chạy

- Web giữ `runGraph`: đúng graph đã gửi khi Run, hoặc graph agent trả về sau refresh.
- **Lệch** khi `experimentId`, node (loại, tên, config) hoặc cạnh khác `runGraph`. So không phụ thuộc thứ tự. Bỏ qua vị trí, `loadRate` và `loadBodyKb`, vì tải lấy hai giá trị này từ canvas mỗi lần bắn. Giá trị thiếu và giá trị mặc định (latency 0, partitions 1…) coi là bằng nhau.
- Khi lệch và đang chạy, hiện một thanh:

```
Drawing has changed since this run started.   [Restart with changes]  [Discard changes]
```

- **Run load** bị khóa khi lệch. "Restart with changes" chính là Run. "Discard changes" khôi phục `runGraph`, giữ vị trí của node còn tồn tại.
- Nếu `experimentId` đã đổi, web dừng run cũ thành công rồi mới Run bản mới. Hiện tại stack cũ bị bỏ rơi (đã tái hiện: 4 container của 2 experiment).
- Metric ghép theo node id: agent thêm `nodeId` vào mỗi dòng metric, tra từ `rec.graph`. Web lưu theo `nodeId`, nên đổi tên không mất badge.
- Kết quả tải hiện tại được gắn nhãn "Before your changes" khi lệch.

**Sửa kèm, cùng đoạn code:** sau khi run lỗi, Run lại cùng experiment làm UI kẹt ở "Warming up" dù agent đã `running` (đã tái hiện). Lý do: effect poll chỉ phụ thuộc `runId`, giá trị này không đổi. Thêm một bộ đếm lần chạy vào dependency.

## 2. Bỏ latency Kafka giả

`images/microservice/publisher.go`: thêm `BatchTimeout: 10 * time.Millisecond`.

Đã thử trên bản copy, cùng graph và script (20 req/s, 5 giây):

| | avg | p95 | lỗi |
|---|---|---|---|
| Hiện tại | 532 ms | 965 ms | 0% |
| `BatchTimeout` 10 ms | 15 ms | 18 ms | 0% |

Khoảng 10 ms còn lại vẫn là thời gian chờ gom lô. Chấp nhận, ghi trong comment.

**Người dùng phải build lại image.** Preflight chỉ kiểm tra image có tồn tại, nên image cũ sẽ âm thầm giữ lỗi. Đổi tag compiler phát ra thành `sds/microservice:2`: ai chưa build sẽ gặp đúng lỗi preflight kèm lệnh build. Worker không đổi tag.

## 3. Sống sót qua refresh

**Web:** dùng middleware `persist` có sẵn của zustand, lưu `experimentId`, `nodes`, `edges` vào localStorage, có số phiên bản. Dữ liệu hỏng hoặc khác phiên bản thì bắt đầu trống. `nextId` phải lấy số tiếp theo từ node đã khôi phục, nếu không id `n1` bị trùng.

**Agent:** thêm `GET /api/runs`, trả các run ở trạng thái `starting`, `running` hoặc `error`:

```ts
{ runId: string; state: RunState; error?: string; graph: Graph; lastLoad?: K6Result; loadInFlight: boolean }[]
```

`GET /api/status/:runId` cũng trả thêm `lastLoad` và `loadInFlight`, để lần tải đang chạy lúc refresh vẫn hiện kết quả khi xong.

**Khi mở trang:**

1. Gọi `/api/runs`. Ưu tiên run trùng `experimentId` trên canvas, sau đó tới run đầu tiên.
2. Có run: gắn lại `runId`, `runGraph`, poll và metric. Stop bật.
3. Canvas trống: nạp graph của run. Canvas có nội dung: giữ nguyên, thanh báo lệch lo phần còn lại.
4. Gọi lỗi: giữ canvas, báo không kết nối được agent.

## 4. Bão hòa đúng nghĩa và chỉ ra chỗ chậm

**Bão hòa.** Tính một lần trong `parseSummary`, thêm `saturated: boolean` vào từng target; web chỉ đọc:

```
expected  = targetRps × durationSec
saturated = expected − requests > max(1, 5% × expected)
```

Ngưỡng 5% là lựa chọn của tôi. `max(1, …)` tránh báo nhầm khi tải rất nhỏ. Cột dropped vẫn hiện số thật.

**Thời gian từng service.** Service đã có histogram `http_request_duration_seconds`, nhưng gồm cả lúc chờ service phía sau. Thêm vào microservice một counter `downstream_wait_seconds_total`, cộng thời gian gọi upstream và publish Kafka, kể cả khi lỗi.

Agent đọc `/metrics` của mọi `service` ngay trước và sau tải, bằng `wget` có sẵn trong image k6 (đã kiểm tra), chạy qua `Runner` trong network của experiment. Từ hiệu hai lần đọc:

```
avgMs = Δduration_sum / Δduration_count
ownMs = (Δduration_sum − Δdownstream_wait) / Δduration_count
```

Kết quả tải thêm `perNode: { nodeId, requests, avgMs, ownMs }[]`. Service không nhận request thì bỏ qua. Đọc metric thất bại thì `perNode` rỗng, kết quả k6 vẫn trả về, và UI ghi "Per-service times unavailable".

**Hiển thị:** bảng "Time per service" dưới bảng tải, sắp theo `ownMs` giảm dần. Dòng đầu gắn "Slowest" khi `ownMs` từ 10 ms trở lên và gấp đôi dòng kế (hoặc chỉ có một dòng). Không gắn khi các service ngang nhau.

Phần này chỉ đo service HTTP. Worker, Kafka, DB và LB chưa có thời gian riêng; UI không được suy ra chúng nhanh.

## Lỗi và kiểm thử

- **Go:** `BatchTimeout` được đặt; counter tăng khi gọi upstream và publish, cả nhánh lỗi.
- **Agent (`FakeRunner`):** `/api/runs` bỏ run đã dừng; metric có `nodeId`; parser hiệu hai lần đọc; đọc metric lỗi vẫn trả kết quả tải.
- **`parseSummary`:** 993/1000 không bão hòa; 940/1000 có; tải 1 req/s thiếu 1 request thì không.
- **Web:** so lệch (đổi tải không lệch, đổi latency có lệch, thứ tự không ảnh hưởng); khóa Run load; khôi phục canvas; id không trùng; Run lại sau lỗi; đổi tên experiment dừng run cũ trước.
- **Docker smoke (`RUN_DOCKER=1`):** `saga-db` avg dưới 50 ms; `service-pair` chỉ đúng Edge B.
- Sửa fixture thiếu `droppedRps` trong test web, để bộ test hết 2 lỗi không được bắt.

## Quy mô và thứ tự

Một PR, bốn nhóm commit: Kafka → bão hòa và thời gian từng service → `/api/runs` và khôi phục → báo lệch. Nhóm sau dùng dữ liệu nhóm trước.

## Giới hạn

- Agent khởi động lại thì quên run, vì `RunStore` nằm trong bộ nhớ. Cách thoát: Run lại cùng experiment, rồi Stop.
- localStorage gắn với một trình duyệt, chưa chia sẻ được. Mở nhiều tab thì tab lưu sau cùng thắng.
- Nạp example vẫn ghi đè canvas, như hiện tại. Undo thuộc nhóm P1.

## Để người làm tự quyết

Tên file/hàm mới, bố cục cụ thể của thanh báo lệch, cách parse Prometheus (chỉ cần ba dòng số, không cần thư viện).
