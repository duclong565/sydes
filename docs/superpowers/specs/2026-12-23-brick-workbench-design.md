# Bàn lắp 3D, số liệu và log thật: thiết kế

Ngày: 2026-12-23 · Trạng thái: đã sửa theo góp ý của TL, chờ duyệt · Làm sau `fix/trustworthy-runs`

Mẫu tham chiếu: `docs/_local/workbench3d/` (chỉ có trên máy, không nằm trong git). Khi mẫu và tài liệu này khác nhau, theo tài liệu này.

## Mục đích

Người dùng tự lắp một hệ thống bằng các khối gạch, chạy nó bằng container thật, bắn tải và nhìn thấy chỗ nghẽn. Mục đích chính là học, nhưng cảm giác phải là "tôi đang tự thiết kế", giống chơi game.

**Xong khi:**

1. Từ bàn trống, người dùng lắp, chạy và bắn tải được mà không rời màn hình.
2. Bấm vào một khối đang chạy là thấy con số quan trọng nhất của nó, lấy từ container thật.
3. `service-pair` với Edge B 480 ms, 200 req/s: Edge B hiện khoảng 96 request bên trong. Sửa còn 20 ms, chạy lại: còn khoảng 4, có vạch đánh dấu lúc chạy lại.
4. Worker không theo kịp thì số event chờ tăng dần, và không được báo đạt mục tiêu.
5. Lỗi của service đọc được trong log, lọc được theo khối.
6. Mọi việc làm được ở app hiện tại vẫn làm được (bảng ở mục 5).

**Không làm:** chơi trên điện thoại, nhiều bàn lắp lưu cùng lúc, tìm kiếm trong log, số liệu theo từng partition, phần cloud.

**Coi là thất bại nếu:** màn hình hiện một con số bịa hoặc đã cũ như thể nó đang đo thật.

## Cách làm đã cân nhắc

| Quyết định | Chọn | Đã loại |
|---|---|---|
| Vẽ bàn lắp | three.js, thay hẳn React Flow | Giữ cả hai: hai bộ tương tác phải bảo trì. CSS isometric: không xoay được, bạn đã yêu cầu xoay và thu phóng |
| Gắn vào React | Một module three.js riêng, React chỉ mount nó | `react-three-fiber`: thêm thư viện, và phải viết lại toàn bộ mẫu |
| Đọc số trực tiếp | Dùng lại `scrape` hiện có, mỗi 1,5 giây | Mở port từng service ra máy. Prometheus: thêm container và cấu hình |
| Kiểm tra bản lắp hợp lệ | Gọi `POST /api/compile` sẵn có | Chép luật sang web: hai bản luật sẽ lệch nhau |

Đo thử trên máy này: một lần `docker run` kiểu `scrape` mất khoảng 0,18 giây, nên vừa nhịp 1,5 giây.

## 1. Mẫu khác engine thật ở đâu

Mẫu tự mô phỏng nên có chỗ engine chưa làm được. Đây là phần cần đọc kỹ nhất.

| Trong mẫu | Engine hiện tại | Quyết định |
|---|---|---|
| Kéo tải trực tiếp, chạy mãi tới khi dừng | k6 chạy một lượt, tốc độ và thời lượng cố định | Tải chạy theo lượt: chọn tốc độ và số giây. Đang bắn thì khóa hai ô này |
| Trung bình cập nhật liên tục | k6 chỉ trả kết quả khi xong | Đang bắn: "Measuring, 12 of 30 s". Số của từng khối vẫn trực tiếp. Trung bình hiện khi xong. `/api/runs` và `/api/status` trả thêm `load: { startedAt, durationSec, targets }` để refresh vẫn đếm đúng |
| Worker có "Time per event" | Image đọc được `LATENCY_MS`, nhưng compiler không truyền | Compiler truyền `LATENCY_MS` và `ERROR_RATE` cho worker |
| Service gọi nhiều service hoặc nhiều Kafka | Chỉ dây cuối cùng có tác dụng, các dây khác bị bỏ qua âm thầm | Compiler từ chối và nói rõ: tối đa một service và một Kafka |
| Worker đọc nhiều Kafka | Chỉ dùng địa chỉ của Kafka cuối cùng | Compiler từ chối: đúng một Kafka |
| Nhiều load balancer | Đã bị từ chối, nhưng bằng lỗi trùng port khó hiểu | Chỉ viết lại câu lỗi: tối đa một load balancer |
| Generator nối thẳng vào một service | Bị từ chối vì service "không có dây nào" | Service có `loadRate` được tính là đã nối |
| Traffic generator là một khối | Không có trong graph, tải nằm ở `loadRate` của node | Xem mục 2 |

Compiler hiện còn nhận những bản lắp chắc chắn hỏng (đã chạy thử). Vì nút Start sẽ dựa vào compiler, phải từ chối thêm:

- **Vòng lặp service** (A → B → A): mỗi request gọi vòng cho tới khi quá hạn 2 giây, làm ngập máy người dùng.
- **Tên khối không có chữ cái a–z hoặc số nào** (ví dụ `订单`): sinh ra service không tên.
- **Tên bản lắp không hợp lệ với Docker** (ví dụ `My Shop`). Người dùng vẫn được đặt tên tự do: web giữ tên hiển thị và gửi dạng rút gọn (`my-shop`) làm `experimentId`. Compiler chặn phần còn lại.
- **Thông số sai:** `latencyMs` không phải số nguyên từ 0, `errorRate` ngoài 0–1. Hiện nay container tự chết lúc khởi động.

Từ chối thay vì làm cho engine hỗ trợ, vì mục tiêu của phần này là giao diện. Sau này nới luật không làm hỏng bản lắp cũ.

## 2. Dữ liệu bản lắp

- **Định dạng graph gửi cho agent giữ nguyên.** Vị trí khối và kích thước bàn chỉ lưu ở web.
- Dây Kafka → worker trên bàn được lưu là `worker → kafka` như hiện nay. Chỉ đổi chiều khi vẽ và khi nối.
- **Traffic generator** luôn có đúng một khối, không xóa được. Dây từ nó tới service hoặc LB chính là `loadRate` của khối đó: nối dây đặt 100 req/s, gỡ dây xóa `loadRate`.
  - Một dây: thanh kéo ở ô Traffic chỉnh dây đó.
  - Nhiều dây: ô Traffic hiện tổng; chỉnh từng dây bằng cách bấm vào dây.
- localStorage lên phiên bản 2: khối có `x`, `z` theo ô bàn, thêm kích thước bàn. Dữ liệu phiên bản 1 được giữ khối và dây, nhưng xếp lại vị trí (phiên bản 1 chỉ có trên nhánh chưa merge). Không đọc được thì bắt đầu bàn trống và báo.
- **Graph không có vị trí** (example, run gắn lại, phiên bản 1) dùng chung một hàm xếp: theo chiều dữ liệu chảy, mỗi bước một cột, các khối cùng bước xếp dọc, cách nhau ít nhất một ô.
- **Mục tiêu** là một ô nhập ở Result, mặc định 100 ms, tối thiểu 1, lưu cùng bản lắp ở web.
- Dây `service → db` vẫn hợp lệ ở compiler nhưng không làm gì. Bàn mới không cho nối; bản lắp cũ vẫn mở được, và bấm vào dây sẽ thấy "This cable does nothing: services do not write to databases."
- Hoàn tác và làm lại áp dụng cho khối, dây, thông số và kích thước bàn. Không áp dụng cho việc chạy container.

## 3. Bố cục

Mỗi vùng trả lời một câu hỏi:

```
┌──────────────────────────────────────────────────────────┐
│ Tên bản lắp · trạng thái    Open example · New · ↶ ↷     │
├───────┬──────────────────────────────────┬───────────────┤
│ Parts │            Bàn lắp 3D            │ Khối đang chọn│
│ khối  │                                  │ thông số + số │
│ để kéo│   [Turn|Move] [− 87% +] [Log]    │ (không chọn:  │
│       ├──────────────────────────────────┤  số mọi khối, │
│ Cables│ Log (mặc định đóng)              │  cỡ bàn)      │
├───────┴──────┬──────────────┬────────────┴───────────────┤
│ System       │ Traffic      │ Result                     │
└──────────────┴──────────────┴────────────────────────────┘
```

- Nút đỏ đặc luôn là bước tiếp theo, mỗi lúc nhiều nhất một nút. Nút viền là việc khác.
- **Bàn lắp:** xoay, dời, thu phóng; kéo mép bàn để đổi kích thước, không nhỏ hơn vùng có khối. Mở log thì bàn thu lại cho vừa.
- **Nhãn:** tên khối luôn đọc được. Khi hai nhãn đè nhau, ẩn dòng số của khối không được chọn trước, rồi dời nhãn. Mẫu hiện chưa làm được điều này.
- **Start** bị khóa khi `/api/compile` báo lỗi, và hiện lỗi đầu tiên kèm tên khối. Bấm vào lỗi thì chọn khối đó. Gọi khi bản lắp ngừng đổi 300 ms. Câu lỗi của compiler được viết lại cho người học, vì chúng giờ hiện thẳng trên màn hình.
- Thêm khối bằng bàn phím phải chừa ít nhất một ô trống quanh khối.
- Mọi thao tác kéo thả đều có cách làm bằng bàn phím: mũi tên để dời, "Connect to" để nối. Tôn trọng cài đặt giảm chuyển động.
- Trình duyệt không có WebGL: hiện lý do thay vì trang trắng.

## 4. Số liệu và log

### Số trực tiếp

Kênh `GET /api/metrics/:runId` giữ nguyên các trường cũ, thêm các trường tùy chọn cho mỗi dòng. Agent gửi tổng cộng dồn; web tự tính tốc độ từ hai lần đọc liền nhau.

| Trường mới | Lấy từ | Dùng cho |
|---|---|---|
| `at` | giờ của agent lúc đọc xong, ms, không phải lúc gửi | tính tốc độ |
| `ok`, `failedOwn`, `failedCall`, `failedPublish` | `http_requests_total` theo mã 200, 500, 502, 503 | service |
| `inFlight` | `http_in_flight_requests` | service |
| `busySec`, `waitSec` | hai tổng thời gian sẵn có | thời gian riêng |
| `consumed` | `messages_consumed_total`, mọi trạng thái | worker |

Quy tắc đọc:

- **Mỗi run chỉ có một bộ đọc**, mọi tab dùng chung. Hiện nay mỗi tab tự đọc, nên hai tab là gấp đôi container. Lần đọc trước chưa xong thì bỏ nhịp.
- **Stop và chạy lại** tắt bộ đọc và k6 trước, rồi mới gọi `docker compose down`, để không còn container nào bám vào network đang gỡ.
- Một service không trả lời thì chỉ khối đó mất số. Hiện nay `scrape` bỏ cả lượt. Số nào cần nhiều khối (event chờ, chỗ chậm nhất) thì thiếu một khối là ghi "No live data", không cộng phần còn lại.
- `parseSamples` hiện bỏ qua khối không có đủ ba số HTTP, nên worker cần nhánh đọc riêng.
- Tổng bị giảm nghĩa là container khởi động lại: bỏ khoảng đó, không vẽ số âm.
- Quá 5 giây không có số mới: ghi "No live data" thay cho số cũ.

### Con số chính của mỗi loại khối

| Khối | Số lớn | Số phụ |
|---|---|---|
| Service | Request bên trong lúc này | Đến mỗi giây, thời gian riêng, lỗi mỗi giây |
| Worker | Event xong mỗi giây | Giới hạn "at most 1000 / ms", số đang chờ |
| Kafka | Event đang chờ | Vào, ra mỗi giây |
| Database | Ghi mỗi giây | Tổng đã ghi |
| Load balancer | Request mỗi giây, đếm tại các service phía sau | Phần chia cho từng service. Service nào còn nơi khác gọi tới thì ghi "—" |
| Traffic generator | Đã trả lời so với đã đặt, của lượt trước | |

- Tốc độ trên dây service → service và service → Kafka tính từ số liệu của khối gửi, không phải khối nhận.
- Không có request nào xong giữa hai lần đọc thì thời gian riêng ghi "—".
- **Event đang chờ** = request thành công (200) của các service gửi vào Kafka đó, trừ `consumed` của các worker đọc nó. Đã đo ở 1000 req/s với worker không trễ: lệch 9, rồi 0.
- Đây là số tính ra, có thể lệch nhẹ khi publish quá hạn nhưng Kafka vẫn nhận. Không hiện số âm.
- Giới hạn của worker là trần lý thuyết. Bản thân mỗi event tốn thêm khoảng 0,17 ms kể cả ghi database (đo thật), nên phải ghi "at most". Worker đặt 0 ms thì không vẽ vạch giới hạn.
- Nhiều worker chung một Kafka chia nhau theo partition. Worker không nhận event nào trong khi Kafka vẫn có event: "Idle, no partition left" nếu số worker nhiều hơn số partition.
- Biểu đồ 60 giây, một đường, có vạch lúc chạy lại. Lịch sử giữ ở trình duyệt, mất khi refresh nhưng phải còn sau khi chạy lại: hiện nay đóng kênh số liệu là xóa sạch. Kênh bị đứt thì tự nối lại.
- **CPU và RAM** nằm trong "More" của khung phải, kèm câu "A slow service here only waits, so its CPU stays low."

### Khối gạch chuyển động

Các viên gạch nhỏ vẽ theo số đo thật: số viên nằm trong khối theo `inFlight` hoặc số event chờ, tốc độ trên dây theo request mỗi giây. Chuyển động được làm chậm 10 lần và ghi rõ trên màn hình. Mỗi viên đại diện bao nhiêu request được chọn theo tải, sao cho không quá 600 viên. Vượt sức chứa của khối thì con số trên nhãn vẫn là số thật.

### Kết quả

- Trung bình là của k6, tính theo số request của từng đích. "Details" mở bảng theo từng đích đang có: p95, max, lỗi, bị bỏ.
- Đạt mục tiêu khi: trung bình không quá mục tiêu, lỗi không quá 1%, không đích nào bão hòa, và worker theo kịp.
- **Worker theo kịp** khi số event chờ, từ trước lượt tới lần đọc cuối lúc k6 còn chạy, tăng không quá `max(10, 1% số event đã gửi trong lượt)`. Agent tính và lưu vào `lastLoad`, nên refresh không mất. Không đọc được thì ghi "Could not check the workers", không báo đạt.
- Chỗ nghẽn, theo thứ tự ưu tiên:
  1. Khối tự gây lỗi: chỉ tính mã 500. Mã 502 nghĩa là khối nó gọi có lỗi, nên không được đổ cho nó. Mã 503 chỉ vào Kafka phía sau.
  2. Worker không theo kịp.
  3. Service chậm nhất theo quy tắc `ownMs` đã có, và chỉ khi đọc được **mọi** service. Service chậm nhất cũng dễ không trả lời nhất, nên thiếu nó thì sẽ chỉ nhầm khối khác.
  4. Không khối nào nổi trội thì nói vậy.
- `perNode` thêm số request theo từng mã.
- Kết quả lượt trước được giữ cạnh lượt mới để so, kể cả sau khi chạy lại. Hiện nay Run xóa nó.
- **Stop traffic:** `POST /api/load/:runId/stop`. Container k6 có tên `sds-<id>-k6` để dừng được.
  - Lượt bị dừng trả `{ stopped: true }`, ở cả request đang chờ lẫn `/api/status`, không phải lỗi 500. Màn hình ghi "Stopped early, no average".
  - Bấm dừng khi k6 chưa kịp khởi động thì k6 không được chạy nữa.

### Log

- `GET /api/logs/:runId` thêm `entries: { nodeId, at, text, error }[]`. Agent tách từ `docker compose logs --timestamps`. `lines` bị bỏ ở PR 2, khi ngăn cũ không còn.
- **Dòng lỗi** là dòng có `error:` (image của ta), mức `ERROR` hoặc `FATAL` (Kafka, Postgres), hoặc `[error]` trở lên (nginx).
- Ngăn log có: lọc theo khối, chỉ lỗi, tạm dừng, bấm tên khối để chọn khối. Tạm dừng chỉ giữ yên màn hình; bấm tiếp thì hiện các dòng mới nhất.
- **Service:** thêm nhiều nhất một dòng lỗi mỗi giây cho mỗi loại lỗi, ví dụ `error: 40 requests failed in the last second (500)`. Hiện tại service lỗi mà không ghi gì.
- **Worker:** bỏ dòng `consumed N` cho từng event (đo thật: 14.002 event tạo 14.002 dòng). Lỗi giả lập và lỗi ghi database gộp theo giây như trên.
- **nginx:** tắt log từng request, giữ log lỗi.
- Dòng "Holding 96 requests" trong mẫu bị bỏ. Container không tự ghi dòng đó, và biểu đồ đã thể hiện.
- Hành vi image đổi nên tag lên `sds/microservice:3` và `sds/worker:2`. Ai chưa build sẽ gặp lỗi kèm đúng lệnh build.

## 5. Những gì app hiện tại có và chỗ mới của nó

| Hiện tại | Chỗ mới |
|---|---|
| Tên experiment | Tên bản lắp, góc trên trái |
| Load example | "Open example"; có hoàn tác. Ba example chưa có tải được thêm `loadRate` để mở ra là đã nối generator |
| Preview, tab Compose | "View compose file" ở ô System |
| Tab Status | Đèn trên từng khối, "4 of 6 containers ready" |
| Tab Logs, Metrics | Ngăn log, khung phải, "Details" ở Result |
| Báo bản lắp đã đổi | Ô System: "Restart with changes" và "Discard" |
| Payload: `msPerKb`, `loadBodyKb` | "More" của service, và của dây tải |
| Latency, lỗi, partition | Khung phải. Lỗi hiện theo %, lưu theo tỉ lệ 0–1 như cũ |
| Gắn lại sau refresh, báo lỗi agent | Giữ nguyên hành vi |

## 6. Code

- `web/src/board/`: module three.js, không biết gì về React hay agent. Nhận bản lắp và số liệu, phát ra thao tác của người dùng.
- Phần tính toán (tốc độ, event chờ, chỗ nghẽn, xếp vị trí, đọc dữ liệu cũ) là hàm thuần trong file riêng, có test.
- Phần chạy và nối lại experiment đang nằm trong `App.tsx` được tách thành một hook, giữ nguyên hành vi đã sửa ở nhánh trước.
- Phụ thuộc web: thêm `three`, bỏ `@xyflow/react`. Xóa `Canvas`, `FlowEdge`, `SdsNode`, `NodeMetricBadge`, `Drawer` cùng test của chúng.
- Luật "đúng một Kafka" làm phần đọc nhiều topic của worker thành thừa: xóa vòng gom topic trong compiler và nhánh `GroupTopics` trong image.
- Mã của mẫu được viết lại thành TypeScript khi đưa vào, không chép nguyên.

## 7. Thứ tự làm

Hai PR, mỗi PR dùng được riêng:

1. **Số liệu và log thật:** image Go, compiler (luật mới, worker latency, tắt log nginx), agent (số trực tiếp, log tách dòng, dừng tải). Giao diện hiện tại vẫn chạy.
2. **Bàn lắp 3D:** toàn bộ phần web, rồi cập nhật `CLAUDE.md` và báo cáo UI.

## Kiểm thử

- **Go:** gộp lỗi theo giây; worker không ghi dòng cho từng event.
- **Test hiện có phải sửa:** `saga-chain.smoke` đang chờ dòng log `consumed`, chuyển sang đọc `/metrics`; tag image trong `service.test`, `worker.test`, `controller.test` và `k6-runner.smoke`; test nhiều topic trong `config_test.go`.
- **Compiler:** mỗi luật mới có một ca bị từ chối và một ca được nhận; bốn example vẫn hợp lệ; worker nhận `LATENCY_MS`.
- **Agent (`FakeRunner`):** một service không trả lời không làm mất số của khối khác; hai tab chỉ có một bộ đọc; Stop tắt bộ đọc và k6 trước `down`; tách log theo khối và lỗi; dừng tải trước, trong và sau khi k6 chạy; worker 950/s nhận 1000/s trong 10 giây bị báo không theo kịp; A gọi B, B lỗi thì chỉ B bị nêu tên.
- **Web:** tốc độ và event chờ, gồm cả khi container khởi động lại; quy tắc đạt mục tiêu; đọc dữ liệu phiên bản 1; lịch sử và kết quả cũ còn sau khi chạy lại; trả lời compile đến trễ không ghi đè cái mới; hoàn tác; generator và `loadRate` khớp hai chiều; khóa Start khi compile lỗi; số cũ quá 5 giây không còn hiện.
- **Trình duyệt thật + Docker:** sáu tiêu chí "Xong khi", ở 1440×900 và 1100×720.
- **Tốc độ:** từ 50 khung hình/giây trên máy này với 20 khối và 600 viên.

## Rủi ro

- **Mỗi 1,5 giây tạo một container đọc số** làm máy yếu nặng thêm, và có thể ảnh hưởng nhẹ tới kết quả tải. PR 1 phải so trung bình khi bật và tắt đọc số. Lệch quá 5% thì chuyển sang một container chạy sẵn và `docker exec` (đo thử: khoảng 0,06 giây mỗi lần).
- **Luật mới có thể từ chối bản lắp đang lưu** nếu có dây thừa, vòng lặp hoặc thông số sai. Trước đây chúng bị bỏ qua hoặc hỏng lúc chạy; nay người dùng phải sửa, và được chỉ đúng khối.
- **Bỏ React Flow là thay toàn bộ phần tương tác.** Vì vậy PR 2 chỉ xong khi bảng ở mục 5 đã được đi qua từng dòng.

## Để người làm tự quyết

Tên file và hàm, thuật toán dời nhãn, cách chia viên gạch, chi tiết hoạt ảnh.
