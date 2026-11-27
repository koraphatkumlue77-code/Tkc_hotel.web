# A-3 หลักฐาน EXPLAIN ก่อน/หลังมี index

รันจริงบนเครื่อง 23 พ.ย. 2569 ด้วย MySQL Workbench (root@localhost:3306)
ฐานทดลอง `tkc_explain_demo` คัดลอกโครงสร้างตาราง Booking จาก `tkc_hotel_dev` ด้วย
`CREATE TABLE Booking LIKE tkc_hotel_dev.Booking;` แล้วใส่ข้อมูลจำลอง **200,000 ใบจอง**
(`SELECT COUNT(*)` = 200000) ไม่แตะฐาน dev และ test

## Demo A : ค้นใบจองด้วยรหัสจอง — UNIQUE KEY `uq_booking_code`

ของจริงในโค้ด: `WHERE booking_code = ?` (bookings/repository.js)

```sql
EXPLAIN FORMAT=TRADITIONAL
SELECT * FROM tkc_explain_demo.Booking WHERE booking_code = 'DEMO-0150000';
```

| | type | possible_keys | key | key_len | ref | rows |
|---|---|---|---|---|---|---|
| **ก่อน** (ลบ index) | ALL | NULL | NULL | NULL | NULL | **198,996** |
| **หลัง** (มี index) | const | uq_booking_code | uq_booking_code | 82 | const | **1** |

EXPLAIN แบบ tree ตอนยังไม่มี index:
`-> Filter: (booking.booking_code = 'DEMO-0150000')  (cost=20212 rows=19900)`
`    -> Table scan on Booking  (cost=20212 rows=198996)`

อ่านจาก 198,996 แถว เหลือ 1 แถว

## Demo B : ค้นการจองที่ยังมีผลในช่วงวัน — KEY `idx_booking_availability`

index จริงในสคีมา: `(status, check_in_date, check_out_date, hold_expires_at)`
เงื่อนไขเดียวกับ query นับห้องว่างใน `ensureInventory()` / BR-12

```sql
EXPLAIN FORMAT=TRADITIONAL
SELECT booking_id, booking_code, status, check_in_date, check_out_date
FROM tkc_explain_demo.Booking
WHERE status IN ('CONFIRMED','CHECKED_IN')
  AND check_in_date < '2024-10-10' AND check_out_date > '2024-10-05';
```

| | type | possible_keys | key | key_len | rows |
|---|---|---|---|---|---|
| **ก่อน** (ลบ index) | ALL | NULL | NULL | NULL | **198,996** |
| **หลัง** (มี index) | range | idx_booking_availability | idx_booking_availability | 205 | **1,137** |

อ่านจาก 198,996 แถว เหลือ 1,137 แถว ประมาณ 175 เท่า

## สรุปสำหรับตอบอาจารย์

- `type = ALL` กับ `key = NULL` แปลว่าฐานข้อมูลอ่านทั้งตาราง
- `type = const` แปลว่าอ่านแถวเดียวผ่าน unique index
- `type = range` แปลว่าอ่านเฉพาะช่วงที่ index ชี้ ไม่ใช่ทั้งตาราง
- index ทั้งสองตัวนี้มีอยู่จริงใน `database/schema.sql` อยู่แล้ว (บรรทัด 79 และ 84) การทดลองนี้แค่ลบออกชั่วคราวในฐานจำลองเพื่อเทียบ

## หมายเหตุวิธีรัน (สำคัญ)

ใน MySQL Workbench เวอร์ชันนี้ `Cmd+Shift+Return` รัน **เฉพาะคำสั่งที่เคอร์เซอร์อยู่**
ถ้าจะรันทั้งไฟล์ให้ใช้เมนู **Run → Execute**
และคำสั่ง `USE` ไม่ส่งผลข้ามคำสั่งในชุดเดียวกัน จึงควรเขียนชื่อฐานเต็ม `tkc_explain_demo.Booking`

ล้างฐานทดลองเมื่อไม่ใช้แล้ว: `DROP DATABASE tkc_explain_demo;`
