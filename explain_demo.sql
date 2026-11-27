-- ============================================================
-- วิธีรันใน MySQL Workbench (ทดสอบแล้ว 23 พ.ย. 2569)
--   * เมนู Run -> Execute  = รันทั้งไฟล์
--   * Cmd+Shift+Return     = รันเฉพาะคำสั่งที่เคอร์เซอร์อยู่ (ไม่ใช่ทั้งไฟล์)
--   * คำสั่ง USE ไม่ส่งผลข้ามคำสั่งในชุดเดียวกัน จึงเขียนชื่อฐานเต็มไว้ในส่วน DEMO
--   * ผลรันจริงอยู่ในไฟล์ EXPLAIN_RESULTS.md
-- ============================================================

-- ============================================================
-- A-3 : หลักฐาน EXPLAIN ก่อน/หลังมี index  (TKC Hotel)
-- ใช้ฐานชั่วคราว tkc_explain_demo  -> ไม่แตะ tkc_hotel_dev / tkc_hotel_test
-- ตาราง Booking ในฐานนี้คัดลอกโครงสร้างและ index จากของจริง (CREATE TABLE ... LIKE)
-- วิธีรัน (Terminal):  mysql -u root -p < explain_demo.sql
--   หรือเปิดใน MySQL Workbench แล้วรันทีละส่วนเพื่อจับภาพหน้าจอ
-- ============================================================

DROP DATABASE IF EXISTS tkc_explain_demo;
CREATE DATABASE tkc_explain_demo CHARACTER SET utf8mb4;
USE tkc_explain_demo;

-- ---------- 0) เตรียมข้อมูล 200,000 ใบจอง ----------
CREATE TABLE Booking LIKE tkc_hotel_dev.Booking;   -- คัดลอกคอลัมน์ + index (ไม่คัดลอก foreign key)

SET SESSION cte_max_recursion_depth = 200000;
INSERT INTO Booking
  (booking_code, customer_id, status, check_in_date, check_out_date,
   deposit_rate, room_subtotal_snapshot, service_subtotal_snapshot,
   discount_total_snapshot, total_snapshot)
WITH RECURSIVE seq (n) AS (
  SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 200000
)
SELECT CONCAT('DEMO-', LPAD(n, 7, '0')),
       1 + n % 500,
       CASE WHEN n % 100 = 0 THEN 'CONFIRMED'      -- 1%  ยังมีผลต่อห้อง
            WHEN n % 100 = 1 THEN 'CHECKED_IN'     -- 1%  ยังมีผลต่อห้อง
            WHEN n % 2   = 0 THEN 'CHECKED_OUT'    -- ที่เหลือเป็นประวัติเก่า
            ELSE 'CANCELLED' END,
       DATE_ADD('2024-01-01', INTERVAL n % 997 DAY),
       DATE_ADD('2024-01-01', INTERVAL (n % 997) + 1 + n % 3 DAY),
       20.00, 1500.00, 0.00, 0.00, 1500.00
FROM seq;

ANALYZE TABLE Booking;
SELECT COUNT(*) AS total_bookings FROM Booking;   -- ต้องได้ 200000
SHOW INDEX FROM Booking;                          -- ดู index ที่มีอยู่ (ถ่ายภาพไว้ก็ได้)

-- ============================================================
-- DEMO A : ค้นใบจองด้วยรหัสจอง  (UNIQUE KEY uq_booking_code)
-- โค้ดจริง: api/modules/bookings/repository.js  (WHERE booking_code = ?)
-- ============================================================

-- A-ก่อน : ลบ index แล้ว EXPLAIN   << ถ่ายภาพ "ก่อน"
ALTER TABLE Booking DROP INDEX uq_booking_code;
EXPLAIN SELECT * FROM Booking WHERE booking_code = 'DEMO-0150000';
-- คาดว่าเห็น: type = ALL , key = NULL , rows ประมาณ 200,000  (อ่านทั้งตาราง)
EXPLAIN ANALYZE SELECT * FROM Booking WHERE booking_code = 'DEMO-0150000';   -- ดูเวลาจริง (actual time)

-- A-หลัง : สร้าง index กลับ แล้ว EXPLAIN   << ถ่ายภาพ "หลัง"
ALTER TABLE Booking ADD UNIQUE KEY uq_booking_code (booking_code);
EXPLAIN SELECT * FROM Booking WHERE booking_code = 'DEMO-0150000';
-- คาดว่าเห็น: type = const , key = uq_booking_code , rows = 1
EXPLAIN ANALYZE SELECT * FROM Booking WHERE booking_code = 'DEMO-0150000';

-- ============================================================
-- DEMO B : เช็คการจองที่ยังมีผลในช่วงวัน  (KEY idx_booking_availability)
-- index ในสคีมาจริง: (status, check_in_date, check_out_date, hold_expires_at)
-- ส่วนนี้คือเงื่อนไขเดียวกับ query นับห้องว่างใน ensureInventory() / BR-12
-- ============================================================

-- B-ก่อน
ALTER TABLE Booking DROP INDEX idx_booking_availability;
EXPLAIN SELECT booking_id, booking_code, status, check_in_date, check_out_date
FROM Booking
WHERE status IN ('CONFIRMED', 'CHECKED_IN')
  AND check_in_date < '2024-10-10' AND check_out_date > '2024-10-05';
-- คาดว่าเห็น: type = ALL , key = NULL , rows ประมาณ 200,000
EXPLAIN ANALYZE SELECT booking_id, booking_code, status, check_in_date, check_out_date
FROM Booking
WHERE status IN ('CONFIRMED', 'CHECKED_IN')
  AND check_in_date < '2024-10-10' AND check_out_date > '2024-10-05';

-- B-หลัง
ALTER TABLE Booking ADD KEY idx_booking_availability (status, check_in_date, check_out_date, hold_expires_at);
ANALYZE TABLE Booking;
EXPLAIN SELECT booking_id, booking_code, status, check_in_date, check_out_date
FROM Booking
WHERE status IN ('CONFIRMED', 'CHECKED_IN')
  AND check_in_date < '2024-10-10' AND check_out_date > '2024-10-05';
-- คาดว่าเห็น: type = range , key = idx_booking_availability , rows ลดลงเหลือหลักพัน
EXPLAIN ANALYZE SELECT booking_id, booking_code, status, check_in_date, check_out_date
FROM Booking
WHERE status IN ('CONFIRMED', 'CHECKED_IN')
  AND check_in_date < '2024-10-10' AND check_out_date > '2024-10-05';

-- ============================================================
-- DEMO C (แถม A-4) : ฐานข้อมูลปฏิเสธข้อมูลผิด  (ใช้ตาราง Booking ชุดเดียวกัน)
-- แต่ละคำสั่งต้อง "ERROR" ทุกบรรทัด นั่นคือสิ่งที่ต้องการโชว์
-- ============================================================

-- C1 CHECK chk_booking_date_range : วันออกต้องมากกว่าวันเข้า
INSERT INTO Booking (booking_code, customer_id, status, check_in_date, check_out_date,
  deposit_rate, total_snapshot)
VALUES ('BAD-DATE-1', 1, 'CONFIRMED', '2026-12-05', '2026-12-01', 20.00, 1500.00);
-- คาดว่า: ERROR 3819 Check constraint 'chk_booking_date_range' is violated.

-- C2 UNIQUE uq_booking_code : รหัสจองห้ามซ้ำ
INSERT INTO Booking (booking_code, customer_id, status, check_in_date, check_out_date,
  deposit_rate, total_snapshot)
VALUES ('DEMO-0000002', 1, 'CONFIRMED', '2026-12-01', '2026-12-03', 20.00, 1500.00);
-- คาดว่า: ERROR 1062 Duplicate entry 'DEMO-0000002' for key 'Booking.uq_booking_code'

-- C3 FOREIGN KEY ... ON DELETE RESTRICT : ต้องรันใน tkc_hotel_test (ตารางจริงมี FK) ไม่ใช่ฐานชั่วคราวนี้
--   USE tkc_hotel_test;
--   DELETE FROM Customer WHERE customer_id = (SELECT customer_id FROM Booking LIMIT 1);
--   คาดว่า: ERROR 1451 Cannot delete or update a parent row: a foreign key constraint fails

-- ---------- ล้างฐานชั่วคราวเมื่อเสร็จ ----------
-- DROP DATABASE tkc_explain_demo;
