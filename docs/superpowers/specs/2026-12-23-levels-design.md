# Màn chơi: thiết kế

Ngày: 2026-12-23 · Trạng thái: đã duyệt, làm level 0–4 trước

Mockup bấm chơi được: `docs/_local/levels-mockup.html` (chỉ có trên máy). Khi mockup và tài liệu này khác nhau, theo tài liệu này.

## Mục đích

Người chơi nhận một đơn hàng ("240 người mỗi giây mua vé"), một ít gạch đã cấu hình sẵn, và phải lắp thành hệ thống chịu được tải thật. Gạch vừa đủ: lắp đúng thì qua, lắp sai thì thấy ngay chỗ nào tắc. Học bằng cách giải đố, không phải đọc bài.

**Xong khi:**

1. Người chưa biết gì qua được level 0 chỉ nhờ chữ trên màn hình.
2. Mỗi level: lời giải đúng qua 10/10 lần chạy trên Docker thật, mỗi cách sai đã liệt kê trượt 10/10 lần.
3. Trượt thì màn hình chỉ ra khối tắc và số đo thật của nó, không nói luôn cách sửa.
4. Level không bao giờ ghi đè bản vẽ tự do của người chơi.

**Không làm:** trình tạo level, tài khoản, bảng xếp hạng, đếm giờ, mạng chơi, chỉnh số trong level.

**Coi là thất bại nếu:** lắp đúng mà máy báo trượt, hoặc màn hình hiện số tính sẵn như thể đo thật.

## Cách làm đã cân nhắc

| Quyết định | Chọn | Đã loại |
|---|---|---|
| Chấm điểm | Chỉ dựa trên số đo của lần chạy thật | So bản vẽ với đáp án: giết cách giải sáng tạo. Tính bằng công thức: thành số bịa |
| Gạch | Khóa cấu hình, người chơi chỉ chọn và nối | Cho kéo thanh số: câu đố thành dò số |
| Giới hạn của service | Thêm "xử lý N request một lúc" vào image | Giữ engine cũ: thêm service hay load balancer không khác gì, nên không có câu đố |
| Nơi chấm | Agent, từ file level của nó | Trình duyệt: sửa được cấu hình và tải |

## 1. Vòng chơi

Đọc đơn hàng → lắp → đoán chỗ tắc → chạy thật → nhìn khối nào ùn → lắp lại.

- Mỗi level dùng một kiểu giới hạn: số khối tối đa, ngân sách, hoặc đúng bấy nhiêu gạch và chỉ còn cách nối là tự do.
- Một nút **Run it** vừa khởi động container vừa bắn tải.
- **Call it:** trước khi chạy, người chơi có thể đoán chỗ tắc đầu tiên, trên các khối đang có. Không bắt buộc, sai không bị phạt. Gọi đúng tên khối tắc ở một lần **trượt** thì có dấu riêng. Không thưởng cho "Nowhere", vì lần qua nào đáp án cũng là nó.
- Trước khi chạy, kiểm tra miễn phí: thiếu dây, vượt ngân sách, request không đi qua đủ khối bắt buộc.
- **Gợi ý** 3 nấc, luôn mở, không trừ điểm: nhìn vào đâu → ý chính → một bước, không phải cả đáp án.
- Luôn có nút **Stop** trong lúc chạy; lần dừng không tính.
- **Mở khóa** theo thứ tự, mỗi chương được bỏ qua một level. Chế độ lắp tự do luôn mở.

## 2. Bằng chứng câu đố chạy được

Thử ngày 2026-12-23 trong một bản sao riêng của repo, image có thêm giới hạn N, tải k6 thật 10 giây, mỗi cách lắp 3 lần.

| Level | Cách lắp | Kết quả |
|---|---|---|
| 1 | Balancer + 2 Desk | Qua, 42 ms |
| 1 | Balancer + 2 Express | Trượt, 37% bị từ chối |
| 1 | Balancer + 2 Hall | Trượt, 152 ms |
| 2 | Balancer + 3 Medium (giá 7) | Qua, 42 ms (9 lần) |
| 2 | Balancer + Big + Medium (giá 7, cùng tổng sức chứa) | Trượt, 9,4–9,9% |
| 2 | Balancer + Big + 2 Small (giá 7) | Trượt, 26% |
| 3 | Stock → Price → Tax | Qua, 135 ms (13/14 lần, xem dưới) |
| 3 | 5 thứ tự còn lại | Trượt cả 5, 24–70% |
| 3 | Thay bằng Stock XL hoặc Price XL | Trượt, 20–25% |
| 4 | 2 Search chung 1 Catalog (giá 9) | Qua, 103 ms |
| 4 | 2 Catalog + 1 Search (giá 8) | Trượt, 18–19% |

Cách sai nào cũng trượt mọi lần chạy. Lời giải đúng trượt oan **một lần**: level 3, 11% bị từ chối, có request mất 1,4 giây, đúng lúc nắp máy bị đóng và máy đi ngủ giữa đợt chạy (theo nhật ký nguồn của macOS). Chạy lại 8 lần thì qua cả 8. Cách chống ở mục 5.

Ở level 1 và 2, lần chạy đầu tiên từng có 0,4–0,5% bị từ chối; 6 lần khởi động nguội sau đó đều là 0%.

Level 7 chạy với image hiện tại: 3 lane không tồn event (3 lần), 4 lane tồn 83–91 event ngay sau khi hết tải (2 lần).

**Thời gian một lượt, đo được:** không Kafka khoảng 1 giây khởi động cộng 10 giây tải. Có Kafka 14–16 giây khởi động cộng 12 giây tải. Dọn bản cũ trước khi chạy lại thêm khoảng 1 giây. Healthcheck dày hơn chỉ bớt khoảng 1,6 giây, nên không đáng làm riêng.

**Hai điều các lần chạy này buộc phải sửa:**

1. Trung bình của k6 tính cả request bị từ chối. Bản 2 Express báo 23 ms trong khi 37% bị từ chối. Level chỉ hiện thời gian của **request được trả lời**.
2. Kafka được coi là sẵn sàng trước khi worker nhận lane. Một lần có 4 worker mà chưa ai có lane nào. Phải đợi mọi lane có chủ rồi mới bắn tải.

## 3. Các level

"40/4" là 40 ms mỗi request, 4 request một lúc. Sức chứa mỗi giây = N × 1000 / thời gian giữ.

**Chương 1, Hold the rush** (không Kafka)

| # | Tên | Bài học | Tải và mục tiêu | Gạch | Lời giải | Bẫy |
|---|---|---|---|---|---|---|
| 0 | First order | Hướng dẫn | 50/s, < 100 ms | Slow 300/30, Quick 40/8 | Thay Slow bằng Quick | |
| 1 | Doors open | Load balancer, thêm bản sao | 150/s, < 80 ms, tối đa 3 khối | Balancer, Desk 40/4 ×2, Express 20/1 ×2, Hall 150/18 ×2 | Balancer + 2 Desk | Express nhanh nhưng chỉ chứa 1; Hall rộng nhưng chậm |
| 2 | Equal shares | Chia đều làm khối yếu gục trước | 240/s, < 80 ms, ngân sách 7 | Balancer 1, Big 40/8 giá 4 ×2, Medium 40/4 giá 2 ×3, Small 40/2 giá 1 ×2 | Balancer + 3 Medium | Big + Medium cùng giá, cùng tổng sức chứa |
| 3 | Who waits for whom | Service gọi vẫn giữ chỗ khi chờ | 100/s, < 180 ms, đúng một Stock, một Price, một Tax | Stock 80/16, Price 40/7, Tax 10/4, Stock XL 200/20, Price XL 90/8 | Stock → Price → Tax | Đặt khối nhanh lên trước; chọn khối XL vì rộng hơn |
| 4 | Copy the right part | Nhân bản đúng chỗ nghẽn | 200/s, < 150 ms, ngân sách 9, mọi request qua Search và Catalog | Balancer 1, Search 80/13 giá 3 ×2, Catalog 20/14 giá 2 ×3 | Balancer → 2 Search → chung 1 Catalog | Nhân bản Catalog rẻ hơn thay vì Search |

**Chương 2, Later is fine** (Kafka)

| # | Tên | Bài học | Lời giải | Bẫy |
|---|---|---|---|---|
| 5 | Thank-you note | Đưa việc phụ ra khỏi lúc khách chờ | Checkout → Kafka → Email worker | Gọi thẳng Email service |
| 6 | One reader per lane | Partition giới hạn số worker | 2 lane + 2 worker | 1 lane + 3 worker: hai worker ngồi chơi |
| 7 | One lane too many | Lane chia không đều | 3 lane + 3 worker | 4 lane + 3 worker: một worker gánh hai lane. 120/s, 12 giây, < 80 ms, ngân sách 10: Order 20/8 giá 2, Kafka 3 hoặc 4 lane giá 2, Worker 20 ms giá 2 ×3, Slow worker 40 ms giá 1 ×2 |
| 8 | Both, not either | Hàng đợi chia event, không nhân bản | Checkout gọi Charge, mỗi service có Kafka và worker riêng (một service chỉ gửi được tới một Kafka) | Hai loại worker chung một Kafka |

**Chương 3, Everything at once**

| # | Tên | Bài học |
|---|---|---|
| 9 | Flash sale | Balancer, Kafka, worker và database cùng lúc |
| 10 | Loud neighbour | Tách riêng để người này quá tải không kéo người kia (bulkhead) |
| 11 | Heavy photos | Kích thước request cũng là tải |
| 12 | The jam moves | Sửa hệ thống đang hỏng: gỡ chỗ nghẽn này thì lộ chỗ tiếp theo |

Số liệu đầy đủ của level 5, 6 và 8–12 sẽ nằm trong file level và chỉ được chốt sau khi chạy thử thật. Hiện mới tính trên giấy.

**Về sau, cần khối mới:** tắt một container giữa chừng, gọi nhiều service, tải tăng vọt, retry và timeout, cache, publish/subscribe, circuit breaker.

**Không đưa vào vì engine không thể hiện thật được:** saga có bước hoàn tác, replication, sharding, CQRS, event sourcing, autoscaling, CDN, và cache có "hit rate" gõ tay.

Vét mọi cách nối bằng mô phỏng (lệch Docker khoảng 1,5 điểm %): level 1, 2, 3, 4 và 7 mỗi level có đúng một cách qua. Bản nháp trước của level 4 có 159 cách, kể cả chỉ đặt một khối.

**Quy tắc biên cho người viết level:** lời giải đúng dùng tối đa 85% sức chứa của mọi khối; cách sai cần ít nhất 120% ở một khối. Khoảng giữa bị cấm. Đo ngoài Docker: 90% và 95% luôn qua, 100% lúc qua lúc trượt, 105% trở lên luôn trượt.

## 4. Engine cần thêm

1. **Giới hạn N của service.** `config.concurrency` → `CONCURRENCY`; bỏ trống = không giới hạn như hiện nay. Hàng chờ dài N. Request giữ chỗ cả lúc chờ service kế tiếp hoặc Kafka. Hàng đầy thì trả 429 ngay.
2. Service gọi phải coi mã ≥ 400 là "service tôi gọi bị lỗi". Hiện chỉ xét ≥ 500, nên 429 sẽ bị tính là thành công.
3. Số đo mới: đang trong hàng, thời gian đứng hàng, số bị từ chối. Thời gian đứng hàng tách khỏi thời gian làm việc, nếu không app sẽ đổ lỗi sai khối.
4. Nginx đếm lượt chung cho mọi tiến trình (`zone`), để "chia đều" là đều thật.
5. Bỏ cổng 80 trên máy của load balancer, và thêm luật "mỗi bản vẽ một load balancer" vào compiler: hiện luật này chỉ có nhờ hai cái giành cùng cổng. k6 chạy trong mạng Docker nên không cần, và bỏ đi mới chạy kiểm tra song song được.
6. Kafka chỉ sẵn sàng khi mọi lane có chủ.
7. k6 đo riêng thời gian của request được trả lời, và ghi số bị từ chối theo từng giây.

Mục 1 dùng được luôn trong chế độ lắp tự do.

## 5. Dữ liệu và chấm điểm

- Level là dữ liệu TypeScript trong `src/levels/` (`levels.ts` và `level-NN.ts`), không phải JSON: trình biên dịch bắt được lỗi gõ sai. `GET /api/levels` trả về mọi thứ trừ lời giải và danh sách cách sai.
- Trình duyệt chỉ gửi id level, gạch đã dùng và dây nối. Agent dựng lại graph từ file của nó, nên sửa số ở trình duyệt không có tác dụng.
- Một hàm thuần trong agent trả `passed`, `failed` hoặc `unclear`. Thiếu số đo thì `unclear`: lần chạy không tính, không báo trượt.
- **Chống trượt oan:** quá tải thật làm giây nào cũng có request bị từ chối (đo được 23–28 mỗi giây, đều đặn). Máy khựng thì dồn vào một lúc. Nếu lỗi hoặc chậm chỉ nằm trong dưới nửa số giây thì kết quả là `unclear`, kèm câu "Your computer was too busy to measure this fairly. This run does not count."
- Điều kiện: trung bình thời gian của request được trả lời, tối đa 1% bị từ chối, worker theo kịp, và **việc bắt buộc có thật sự được làm** (đếm số event mỗi loại worker đã xử lý). Mỗi level ghi danh sách khối bắt buộc; trước khi chạy, agent kiểm mọi đường đi từ nguồn tải, kể cả từng nhánh sau balancer. Hai điều này chặn mẹo bỏ bớt khối chậm.
- Lần chạy của level có id `lv_<số>`, không thể trùng tên bản vẽ tự do. Sau khi tải lại trang, chế độ tự do bỏ qua lần chạy của level và ngược lại.
- Bấm Run it khi bản vẽ tự do đang chạy thì hỏi trước rồi mới dừng nó. Rời level thì container của level bị dọn; nếu tab bị đóng thì agent tự dọn sau 90 giây không ai hỏi tới.
- Bản lắp và tiến độ từng level lưu trong trình duyệt, tách khỏi bản vẽ tự do.

## 6. Màn hình

- **Bản đồ level:** mỗi level là một viên gạch, xếp theo chương. Đã qua: xanh. Tiếp theo: đỏ san hô. Chưa mở: trắng.
- **Trong level:** kệ trái chỉ có gạch được phát, ghi cấu hình, giá và số còn lại. Bên phải là đơn hàng, mục tiêu, ngân sách, gợi ý. Dưới là Run, Call it, Result. Bàn 3D dùng lại nguyên bản.
- **Level 0** có một dòng chỉ dẫn, đổi khi người chơi làm xong bước đó, không có nút "Next".
- **Không chạy được:** Docker tắt hoặc thiếu image thì hiện đúng lỗi của chế độ tự do, không tính là trượt.
- **Kết quả trượt:** "Medium 1 was full. 120 requests came in each second. It turned away 22 of them." Lời khuyên sẵn có trong `verdict.ts` ("Try a faster worker…") không dùng trong level vì nó lộ đáp án.

## 7. Kiểm tra

- `npm test`: mọi lời giải biên dịch được và ở mức ≤ 85%; mọi cách sai bị từ chối hoặc ≥ 120%; vét mọi cách lắp hợp lệ của từng level để bắt lời giải ngoài ý muốn.
- `RUN_DOCKER=1`: chạy thật lời giải và các cách sai qua đúng đường API của game. 10 lần cho level mới, 3 lần trước mỗi bản phát hành.
- Chơi bằng chuột thật từ level 0 tới hết đợt.

## 8. Thứ tự làm

| Đợt | Nội dung | Dừng lại để |
|---|---|---|
| 1 | Giới hạn N trong engine và chế độ lắp tự do | |
| 2 | Khung màn chơi, bản đồ, level 0–3 | **Giám đốc chơi thử.** Không cuốn thì sửa ở đây, trước khi làm thêm |
| 3 | Level 4–8, Kafka chờ đủ lane | |
| 4 | Level 9–12 | |
| 5 | Khối mới, bắt đầu bằng "tắt container giữa chừng" | Thiết kế riêng |

## 9. Rủi ro

| Rủi ro | Cách xử lý |
|---|---|
| Máy yếu hoặc đang bận làm trượt lời giải đúng | Đã gặp một lần khi thử. Biên 85/120, kết quả `unclear` theo từng giây, tải thấp (≤ 240/s). **Chưa thử trên máy thứ hai** |
| Có cách qua level mà không cần hiểu bài | Vét mọi cách lắp trong test, đếm việc bắt buộc |
| Level Kafka mất khoảng 30 giây mỗi lượt | Đặt sau 5 level nhanh; "Call it" cho lúc chờ có việc để nghĩ |
| Giống bài toán số học | Câu đố nằm ở thứ tự và cách chia, không hiện máy tính công suất |
