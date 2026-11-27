-- ======================================================================
-- TKC Hotel: ทุก BR → Query จริงในโค้ด (เรียงตาม BR)
--
-- วิธีค้นในโค้ด (VS Code): Cmd+Shift+F → เปิดปุ่ม ab (ปุ่มกลาง) → พิมพ์ BR-xx
--
-- แต่ละข้อมี 3 แบบ:
--   [คัดลอกจากโค้ดได้เลย]  ค้นตามที่บอก แล้วคัดลอก SQL ในโค้ดไปรันได้ทันที
--   [SELECT รันได้]        SQL จากโค้ด แทน ? ด้วยตัวแปร @... แล้ว รันได้เลย
--   [คำสั่งแก้ข้อมูล]       INSERT/UPDATE จากโค้ด ไม่ต้องรัน → กดบนเว็บ แล้วรัน 'ตรวจผล' ใต้ข้อนั้น
--
-- ก่อนเริ่ม: รันส่วน SET ด้านล่าง 1 ครั้ง (ลากคลุมทั้งก้อนแล้วกดรัน)
-- ======================================================================

USE tkc_hotel_dev;
SET @booking_id    = (SELECT MAX(booking_id) FROM Booking);
SET @customer_id   = (SELECT customer_id FROM Booking WHERE booking_id = @booking_id);
SET @booking_code  = (SELECT booking_code FROM Booking WHERE booking_id = @booking_id);
SET @booking_room_id = (SELECT MIN(booking_room_id) FROM BookingRoom WHERE booking_id = @booking_id);
SET @customer_email = (SELECT email FROM Customer WHERE customer_id = @customer_id);
SET @employee_email = (SELECT email FROM Employee ORDER BY employee_id LIMIT 1);
SET @room_id       = (SELECT MIN(room_id) FROM Room);
SET @room_type_id  = 1;
SET @check_in      = '2026-12-01';
SET @check_out     = '2026-12-03';
SET @guests        = 2;
SET @payment_id    = (SELECT MAX(payment_id) FROM Payment WHERE direction = 'IN');
SET @facility_service_id = (SELECT MIN(service_id) FROM Service WHERE service_kind IN ('FITNESS','SAUNA'));
SET @start_time    = '09:00:00';
SET @tour_from     = CURDATE();
SET @tour_to       = DATE_ADD(CURDATE(), INTERVAL 7 DAY);
SET @tour_round_id = (SELECT MIN(tour_round_id) FROM TourRound WHERE tour_date >= CURDATE());
SET @tour_reservation_id = (SELECT MAX(tour_reservation_id) FROM TourReservation WHERE booking_id = @booking_id);
SET @idempotency_key = 'demo-key';
SELECT @booking_id, @booking_code, @customer_id, @room_id, @payment_id;

-- ----------------------------------------------------------------------
-- BR-1 ข้อมูลห้องในระบบ (REQ-01)
-- โค้ด: api/modules/rooms/repository.js บรรทัด 254  ฟังก์ชัน createRoom()
-- ค้น: BR-1  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- -- เพิ่มห้อง
-- INSERT INTO Room (room_type_id, room_code, current_status, area)  -- ประเภท เลขห้อง สถานะ และพื้นที่
-- VALUES (@room_type_id, @code, 'AVAILABLE', @area);  -- ห้องใหม่เริ่มเป็น AVAILABLE
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT room_id, room_code, room_type_id, current_status, area FROM Room ORDER BY room_id DESC LIMIT 5;

-- ----------------------------------------------------------------------
-- BR-2 หน้าแสดงประเภทห้อง (REQ-01)
-- โค้ด: api/modules/rooms/repository.js บรรทัด 11  ฟังก์ชัน listRoomTypes()
-- ค้น: BR-2  (เปิดปุ่ม ab)
-- [คัดลอกจากโค้ดได้เลย] ไม่มี ? ให้แทน คัดลอกตั้งแต่ /* BR-... */ จนถึงก่อนเครื่องหมาย ` แล้วรันได้ทันที

-- ----------------------------------------------------------------------
-- BR-3 รหัสห้องในหน้าสถานะห้อง (REQ-01)
-- โค้ด: api/modules/rooms/repository.js บรรทัด 127  ฟังก์ชัน listStaffRooms()
-- ค้น: BR-3  (เปิดปุ่ม ab)
-- [SELECT รันได้]
-- ยิง query
SELECT r.room_id AS id, r.room_code AS code, r.current_status AS status,  -- รหัส เลขห้อง และสถานะ
       r.status_version AS statusVersion, r.area, r.updated_at AS updatedAt,  -- เวอร์ชันสถานะ พื้นที่ และเวลาแก้ไข
       rt.room_type_id AS roomTypeId, rt.type_name AS roomTypeName,  -- รหัสและชื่อประเภทห้อง
       rt.capacity  -- ความจุ
FROM Room r JOIN RoomType rt ON rt.room_type_id = r.room_type_id  -- จาก Room เชื่อมกับ RoomType
  -- ใส่เงื่อนไข WHERE ที่สร้างไว้
ORDER BY r.room_code LIMIT 20 OFFSET 0;  -- เรียงตามเลขห้องและแบ่งหน้า

-- ----------------------------------------------------------------------
-- BR-4 หน้าสถานะห้องของต้อนรับ (REQ-01)
-- โค้ด: api/modules/rooms/repository.js บรรทัด 127  ฟังก์ชัน listStaffRooms()
-- ค้น: BR-4  (เปิดปุ่ม ab)
-- ใช้ query เดียวกับ BR-3 ด้านบน

-- ----------------------------------------------------------------------
-- BR-5 คิวงานแม่บ้านอัตโนมัติ (REQ-10)
-- โค้ด: api/modules/room-operations/repository.js บรรทัด 8  ฟังก์ชัน listCleaning()
-- ค้น: BR-5  (เปิดปุ่ม ab)
-- [คัดลอกจากโค้ดได้เลย] ไม่มี ? ให้แทน คัดลอกตั้งแต่ /* BR-... */ จนถึงก่อนเครื่องหมาย ` แล้วรันได้ทันที

-- ----------------------------------------------------------------------
-- BR-6 ค้นห้องว่างตามช่วงวัน (REQ-01)
-- โค้ด: api/modules/rooms/repository.js บรรทัด 26  ฟังก์ชัน findAvailability()
-- ค้น: BR-6  (เปิดปุ่ม ab)
-- [SELECT รันได้]
-- ยิง query ใหญ่คำนวณห้องว่างแต่ละประเภท
SELECT rt.room_type_id AS id, rt.type_name AS name, rt.capacity,  -- รหัส ชื่อ และความจุของประเภทห้อง
       CAST(rt.price_per_night AS CHAR) AS pricePerNight,  -- ราคาต่อคืน
       CAST(rt.breakfast_daily_rate AS CHAR) AS breakfastDailyRate,  -- ราคาอาหารเช้า
       COUNT(r.room_id) AS totalRooms,  -- จำนวนห้องทั้งหมด
       COALESCE(reserved.reserved_rooms, 0) AS reservedRooms,  -- จำนวนห้องที่ถูกจองในช่วงนั้น (ไม่มีให้เป็น 0)
       COALESCE(closed.closed_rooms, 0) AS closedRooms,  -- จำนวนห้องที่ถูกปิด
       COALESCE(cleaning.cleaning_rooms, 0) AS cleaningRooms,  -- จำนวนห้องที่รอทำความสะอาด
       COALESCE(blocked.blocked_rooms, 0) AS blockedRooms  -- จำนวนห้องที่ใช้ไม่ได้ (ปิด หรือ รอทำความสะอาด ไม่นับซ้ำ)
FROM RoomType rt  -- จากตาราง RoomType
JOIN Room r ON r.room_type_id = rt.room_type_id  -- เชื่อมกับห้องจริงของแต่ละประเภท
LEFT JOIN (  -- ตารางย่อย 1: นับห้องที่ถูกจอง
  SELECT br.room_type_id, COUNT(*) AS reserved_rooms  -- นับห้องในการจองตามประเภท
  FROM BookingRoom br  -- จาก BookingRoom
  JOIN Booking b ON b.booking_id = br.booking_id  -- เชื่อม Booking เพื่อดูวันที่และสถานะ
  WHERE b.check_in_date < @check_out AND b.check_out_date > @check_in  -- ช่วงวันที่การจองซ้อนทับกับช่วงที่ค้นหา
    AND (  -- และสถานะต้องเป็น
      (b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > CURRENT_TIMESTAMP)  -- (เปิดวงเล็บเงื่อนไขสถานะ)
      OR b.status IN ('PAYMENT_REVIEW', 'CONFIRMED', 'CHECKED_IN', 'LATE_ARRIVAL')  -- รอจ่ายที่ยังไม่หมดเวลาถือห้อง
    )  -- หรือสถานะที่ยังมีผล
  GROUP BY br.room_type_id  -- (ปิดวงเล็บ)
) reserved ON reserved.room_type_id = rt.room_type_id  -- จัดกลุ่มตามประเภทห้อง
LEFT JOIN (  -- ตั้งชื่อว่า reserved แล้วเชื่อมตามประเภท
  SELECT room.room_type_id, COUNT(DISTINCT close_event.room_id) AS closed_rooms  -- ตารางย่อย 2: นับห้องที่ถูกปิด
  FROM RoomEvent close_event  -- นับห้องที่มีเหตุการณ์ปิด (ไม่นับซ้ำ)
  JOIN Room room ON room.room_id = close_event.room_id  -- จาก RoomEvent
  WHERE close_event.event_type = 'ROOM_CLOSED'  -- เชื่อมกับห้องเพื่อเอาประเภท
    AND COALESCE(close_event.effective_from, close_event.created_at) < @check_out  -- เฉพาะเหตุการณ์ ROOM_CLOSED
    AND COALESCE(close_event.effective_to, '9999-12-31 23:59:59') > @check_in  -- ที่เริ่มปิดก่อนวันออก
    AND NOT EXISTS (  -- และยังไม่หมดช่วงปิดก่อนวันเข้า
      SELECT 1  -- และยังไม่มี
      FROM RoomEvent reopen  -- (เลือกแถวใดก็ได้)
      WHERE reopen.related_event_id = close_event.room_event_id  -- จากเหตุการณ์เปิดห้อง
        AND reopen.event_type = 'ROOM_REOPENED'  -- ที่อ้างอิงการปิดนี้
        AND COALESCE(reopen.effective_from, reopen.created_at) <= @check_in  -- ประเภท ROOM_REOPENED
    )  -- ที่มีผลก่อนหรือตรงวันเข้า
  GROUP BY room.room_type_id  -- (ปิดวงเล็บ NOT EXISTS)
) closed ON closed.room_type_id = rt.room_type_id  -- จัดกลุ่มตามประเภท
LEFT JOIN (  -- ตั้งชื่อว่า closed แล้วเชื่อม
  SELECT room.room_type_id, COUNT(DISTINCT queued.room_id) AS cleaning_rooms  -- ตารางย่อย 3: นับห้องที่รอทำความสะอาด
  FROM RoomEvent queued  -- นับห้องที่อยู่ในคิว (ไม่นับซ้ำ)
  JOIN Room room ON room.room_id = queued.room_id  -- จาก RoomEvent
  WHERE queued.event_type = 'CLEANING_QUEUED'  -- เชื่อมกับห้อง
    AND NOT EXISTS (  -- เฉพาะเหตุการณ์ CLEANING_QUEUED
      SELECT 1 FROM RoomEvent done  -- ที่ยังไม่มี
      WHERE done.related_event_id = queued.room_event_id  -- เหตุการณ์ทำความสะอาด
        AND done.event_type = 'CLEANING_COMPLETED'  -- ที่อ้างอิงคิวนี้
    )  -- และเป็น CLEANING_COMPLETED
  GROUP BY room.room_type_id  -- (ปิดวงเล็บ)
) cleaning ON cleaning.room_type_id = rt.room_type_id  -- จัดกลุ่มตามประเภท
LEFT JOIN (  -- ตั้งชื่อว่า cleaning แล้วเชื่อม
  SELECT blocked_items.room_type_id, COUNT(DISTINCT blocked_items.room_id) AS blocked_rooms  -- ตารางย่อย 4: รวมห้องที่ใช้ไม่ได้ทั้งหมด (นับห้องเดียวครั้งเดียว)
  FROM (  -- จากผลรวมของ 2 ชุดข้อมูลด้านล่าง
    SELECT room.room_type_id, close_event.room_id  -- ชุดแรก: ห้องที่ถูกปิด
    FROM RoomEvent close_event  -- จาก RoomEvent
    JOIN Room room ON room.room_id = close_event.room_id  -- เชื่อมกับห้อง
    WHERE close_event.event_type = 'ROOM_CLOSED'  -- เฉพาะ ROOM_CLOSED
      AND COALESCE(close_event.effective_from, close_event.created_at) < @check_out  -- ที่เริ่มปิดก่อนวันออก
      AND COALESCE(close_event.effective_to, '9999-12-31 23:59:59') > @check_in  -- และยังไม่หมดช่วงปิด
      AND NOT EXISTS (  -- และยังไม่ถูกเปิดคืน
        SELECT 1 FROM RoomEvent reopen  -- หาเหตุการณ์เปิดห้อง
        WHERE reopen.related_event_id = close_event.room_event_id  -- ที่อ้างอิงการปิดนี้
          AND reopen.event_type = 'ROOM_REOPENED'  -- ประเภท ROOM_REOPENED
          AND COALESCE(reopen.effective_from, reopen.created_at) <= @check_in  -- ที่มีผลก่อนหรือตรงวันเข้า
      )  -- (ปิดวงเล็บ)
    UNION  -- รวมกับ (UNION ตัดแถวซ้ำ)
    SELECT room.room_type_id, queued.room_id  -- ชุดที่สอง: ห้องที่รอทำความสะอาด
    FROM RoomEvent queued  -- จาก RoomEvent
    JOIN Room room ON room.room_id = queued.room_id  -- เชื่อมกับห้อง
    WHERE queued.event_type = 'CLEANING_QUEUED'  -- เฉพาะ CLEANING_QUEUED
      AND NOT EXISTS (  -- ที่ยังไม่มี
        SELECT 1 FROM RoomEvent done  -- เหตุการณ์ทำความสะอาด
        WHERE done.related_event_id = queued.room_event_id  -- ที่อ้างอิงคิวนี้
          AND done.event_type = 'CLEANING_COMPLETED'  -- และเสร็จแล้ว
      )  -- (ปิดวงเล็บ)
  ) blocked_items  -- ตั้งชื่อชุดรวมว่า blocked_items
  GROUP BY blocked_items.room_type_id  -- จัดกลุ่มตามประเภท
) blocked ON blocked.room_type_id = rt.room_type_id  -- ตั้งชื่อว่า blocked แล้วเชื่อม
WHERE (@guests IS NULL OR rt.capacity >= @guests)  -- ถ้าไม่ระบุจำนวนแขกให้แสดงทุกประเภท ไม่งั้นเอาที่พักได้พอ
GROUP BY rt.room_type_id, rt.type_name, rt.capacity, rt.price_per_night,  -- จัดกลุ่มตามประเภทห้อง
         rt.breakfast_daily_rate, reserved.reserved_rooms, closed.closed_rooms,  -- คอลัมน์ที่ใช้จัดกลุ่ม (ต่อ)
         cleaning.cleaning_rooms, blocked.blocked_rooms  -- คอลัมน์ที่ใช้จัดกลุ่ม (ต่อ)
ORDER BY rt.room_type_id;  -- เรียงตามรหัสประเภท

-- ----------------------------------------------------------------------
-- BR-7 ตรวจจำนวนคนตอนจอง (REQ-01)
-- โค้ด: api/modules/bookings/repository.js บรรทัด 863  ฟังก์ชัน lockRoomTypes()
-- ค้น: BR-7  (เปิดปุ่ม ab)
-- [SELECT รันได้]
-- ยิง query
SELECT room_type_id AS id, capacity,  -- รหัส ความจุ
       CAST(price_per_night AS CHAR) AS pricePerNight,  -- ราคาต่อคืน
       CAST(breakfast_daily_rate AS CHAR) AS breakfastDailyRate  -- ราคาอาหารเช้า
FROM RoomType  -- จากตาราง RoomType
WHERE room_type_id IN (@room_type_id)  -- ตามรายการ
ORDER BY room_type_id  -- เรียงตามรหัส
FOR UPDATE;  -- ล็อกแถว

-- ----------------------------------------------------------------------
-- BR-8 หน้าการจองของฉัน (REQ-03)
-- โค้ด: api/modules/bookings/repository.js บรรทัด 380  ฟังก์ชัน listMine()
-- ค้น: BR-8  (เปิดปุ่ม ab)
-- [SELECT รันได้]
-- ดึงรายการ
SELECT b.booking_id AS id, b.booking_code AS bookingCode,  -- รหัส รหัสจอง
       b.status, b.channel, DATE_FORMAT(b.check_in_date, '%Y-%m-%d') AS checkIn,  -- สถานะ ช่องทาง วันเช็คอิน
       DATE_FORMAT(b.check_out_date, '%Y-%m-%d') AS checkOut,  -- วันเช็คเอาต์
       b.hold_expires_at AS holdExpiresAt,  -- เวลาหมดการถือห้อง
       CAST(b.deposit_rate AS CHAR) AS depositRate,  -- อัตรามัดจำ
       CAST(b.discount_total_snapshot AS CHAR) AS discountTotal,  -- ยอดส่วนลด
       (SELECT GROUP_CONCAT(p.code ORDER BY bp.sequence_no SEPARATOR ', ')  -- รวมรหัสโปรโมชันเป็นข้อความเดียว
        FROM BookingPromotion bp JOIN Promotion p ON p.promotion_id = bp.promotion_id  -- จาก BookingPromotion เชื่อม Promotion
        WHERE bp.booking_id = b.booking_id) AS promotionCodes,  -- ของการจองนี้
       CAST(b.total_snapshot AS CHAR) AS total,  -- ยอดรวม
       b.created_at AS createdAt, b.updated_at AS updatedAt,  -- เวลาสร้างและแก้ไข
       CASE  -- สถานะที่แสดงให้ลูกค้า
         WHEN b.status = 'PENDING_PAYMENT'  -- ถ้ารอชำระ
              AND b.hold_expires_at <= CURRENT_TIMESTAMP THEN 'EXPIRED'  -- และหมดเวลาถือห้อง 15 นาที → แสดงเป็น EXPIRED
         ELSE b.status  -- ไม่งั้นใช้สถานะจริง
       END AS effectiveStatus  -- ตั้งชื่อว่า effectiveStatus
FROM Booking b  -- จากตาราง Booking
WHERE b.customer_id = @customer_id  -- ของลูกค้าคนนี้
ORDER BY b.created_at DESC, b.booking_id DESC  -- เรียงล่าสุดก่อน
LIMIT 10 OFFSET 0;  -- แบ่งหน้า

-- ----------------------------------------------------------------------
-- BR-9 ฟอร์มเลือกวันเข้าออก (REQ-02)
-- โค้ด: api/modules/bookings/repository.js บรรทัด 37  ฟังก์ชัน createCustomerBooking()
-- ค้น: BR-9  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- -- บันทึกการจองหลัก
-- INSERT INTO Booking  -- ลงตาราง Booking
--   (booking_code, customer_id, status, status_changed_at, channel,  -- คอลัมน์ รหัสจอง ลูกค้า สถานะ เวลาเปลี่ยนสถานะ ช่องทาง
--    check_in_date, check_out_date, hold_expires_at, deposit_rate,  -- วันเข้า วันออก เวลาหมดการถือห้อง อัตรามัดจำ
--    room_subtotal_snapshot, service_subtotal_snapshot,  -- ยอดค่าห้อง ยอดบริการ
--    discount_total_snapshot, total_snapshot)  -- ยอดส่วนลด ยอดรวม
-- VALUES (@booking_code, @resolved_customer_id, @status, CURRENT_TIMESTAMP, @channel, @check_in, @check_out,  -- ค่าที่จะบันทึก
--         IF(@status = 'PENDING_PAYMENT', DATE_ADD(CURRENT_TIMESTAMP, INTERVAL 15 MINUTE), NULL),  -- ถ้ารอชำระ ให้ถือห้องไว้ 15 นาที ไม่งั้นเป็น NULL
--         @deposit_rate, @room_subtotal_cents, @service_subtotal_cents, @discount_total_cents, @total_cents);  -- อัตรามัดจำ และยอดต่างๆ
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT booking_code, status, channel, check_in_date, check_out_date, hold_expires_at, deposit_rate, room_subtotal_snapshot, service_subtotal_snapshot, discount_total_snapshot, total_snapshot FROM Booking WHERE booking_id = @booking_id;

-- ----------------------------------------------------------------------
-- BR-10 ตะกร้าจองหลายห้อง (REQ-02)
-- โค้ด: api/modules/bookings/repository.js บรรทัด 67  ฟังก์ชัน createCustomerBooking()
-- ค้น: BR-10  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- -- บันทึกห้องในการจอง
-- INSERT INTO BookingRoom  -- ลงตาราง BookingRoom
--   (booking_id, room_type_id, guest_count, nightly_rate_snapshot, net_amount)  -- คอลัมน์ การจอง ประเภท จำนวนแขก ราคาต่อคืน ราคารวม
-- VALUES (@booking_id, @room_type_id, @guest_count, @nightly_rate_cents, @net_amount_cents);  -- ค่าทั้ง 5 ช่อง
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT booking_room_id, booking_id, room_type_id, guest_count, nightly_rate_snapshot, net_amount FROM BookingRoom WHERE booking_id = @booking_id;

-- ----------------------------------------------------------------------
-- BR-11 ประวัติการใช้ห้อง (REQ-02)
-- โค้ด: api/modules/stays/repository.js บรรทัด 67  ฟังก์ชัน assign()
-- ค้น: BR-11  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- -- สร้างการจัดห้องใหม่
-- INSERT INTO RoomAssignment  -- ลงตาราง RoomAssignment
--   (booking_room_id, room_id, assigned_by, effective_from, effective_to, reason)  -- คอลัมน์ที่บันทึก
-- VALUES (@booking_room_id, @room_id, @id, @check_in, @check_out, @reason);  -- ค่าทั้ง 6 ช่อง
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT ra.assignment_id, br.booking_id, ra.booking_room_id, ra.room_id, ra.effective_from, ra.effective_to, ra.reason FROM RoomAssignment ra JOIN BookingRoom br ON br.booking_room_id = ra.booking_room_id WHERE br.booking_id = @booking_id ORDER BY ra.assignment_id;

-- ----------------------------------------------------------------------
-- BR-12 ระบบกันจองทับซ้อน (REQ-01)
-- โค้ด: api/modules/bookings/repository.js บรรทัด 899  ฟังก์ชัน ensureInventory()
-- ค้น: BR-12  (เปิดปุ่ม ab)
-- [SELECT รันได้]
-- นับห้องในประเภทนี้
SELECT  -- เลือก 3 ค่า
  (SELECT COUNT(*) FROM Room WHERE room_type_id = @room_type_id) AS totalRooms,  -- [A] จำนวนห้องจริงทั้งหมดในประเภทนี้
  (SELECT COUNT(*)  -- [B] จำนวนห้องที่ถูกจองในช่วงวันซ้อนกัน
   FROM BookingRoom br JOIN Booking b ON b.booking_id = br.booking_id  -- จาก BookingRoom เชื่อม Booking
   WHERE br.room_type_id = @room_type_id  -- ประเภทนี้
     AND b.check_in_date < @check_out AND b.check_out_date > @check_in  -- ช่วงวันที่ทับกัน
     AND ((b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > CURRENT_TIMESTAMP)  -- รอจ่ายที่ยังไม่หมดเวลา
          OR b.status IN ('PAYMENT_REVIEW', 'CONFIRMED', 'CHECKED_IN', 'LATE_ARRIVAL'))) AS reservedRooms,  -- หรือสถานะที่ยังมีผล
  (SELECT COUNT(DISTINCT blocked.room_id)  -- [C] จำนวนห้องที่ใช้ไม่ได้ (ไม่นับซ้ำ)
   FROM (  -- จากผลรวมของ 2 ชุด
     SELECT close_event.room_id  -- C1: ห้องที่ถูกปิด
     FROM RoomEvent close_event  -- จาก RoomEvent
     WHERE close_event.event_type = 'ROOM_CLOSED'  -- เฉพาะ ROOM_CLOSED
       AND COALESCE(close_event.effective_from, close_event.created_at) < @check_out  -- เริ่มปิดก่อนวันออก
       AND COALESCE(close_event.effective_to, '9999-12-31 23:59:59') > @check_in  -- ยังไม่หมดช่วงปิดก่อนวันเข้า
       AND NOT EXISTS (  -- และยังไม่ถูกเปิดคืน
         SELECT 1 FROM RoomEvent reopen  -- หาเหตุการณ์เปิดห้อง
         WHERE reopen.related_event_id = close_event.room_event_id  -- ที่อ้างอิงการปิดนี้
           AND reopen.event_type = 'ROOM_REOPENED'  -- ประเภท ROOM_REOPENED
           AND COALESCE(reopen.effective_from, reopen.created_at) <= @check_in  -- ที่มีผลก่อนหรือตรงวันเข้า
       )  -- (ปิดวงเล็บ)
     UNION  -- รวมกับ
     SELECT queued.room_id  -- C2: ห้องที่รอทำความสะอาด
     FROM RoomEvent queued  -- จาก RoomEvent
     WHERE queued.event_type = 'CLEANING_QUEUED'  -- เฉพาะ CLEANING_QUEUED
       AND NOT EXISTS (  -- ที่ยังไม่มี
         SELECT 1 FROM RoomEvent done  -- เหตุการณ์ทำความสะอาด
         WHERE done.related_event_id = queued.room_event_id  -- ที่อ้างอิงคิวนี้
           AND done.event_type = 'CLEANING_COMPLETED'  -- และเสร็จแล้ว
       )  -- (ปิดวงเล็บ)
   ) blocked  -- ตั้งชื่อชุดรวมว่า blocked
   JOIN Room blocked_room ON blocked_room.room_id = blocked.room_id  -- เชื่อม Room เพื่อดูประเภท
   WHERE blocked_room.room_type_id = @room_type_id) AS blockedRooms;  -- เฉพาะประเภทนี้

-- ----------------------------------------------------------------------
-- BR-13 ฟอร์ม Check-in ของต้อนรับ (REQ-07)
-- โค้ด: api/modules/payments/repository.js บรรทัด 541  ฟังก์ชัน settleStay()
-- ค้น: BR-13  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- -- อัปเดตการจอง
-- UPDATE Booking SET status = @next_status, status_changed_at = CURRENT_TIMESTAMP,  -- สถานะใหม่ และเวลาเปลี่ยน
--   status_changed_by = @employee_id, actual_check_in_at = CURRENT_TIMESTAMP, checked_in_by = @employee_id WHERE booking_id = @booking_id;  -- ผู้เปลี่ยน และคอลัมน์ตาม action
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT booking_code, status, actual_check_in_at, checked_in_by, actual_check_out_at, checked_out_by FROM Booking WHERE status IN ('CHECKED_IN','CHECKED_OUT') ORDER BY status_changed_at DESC LIMIT 5;

-- ----------------------------------------------------------------------
-- BR-14 ทุกการเข้าพักมีรหัสจอง (REQ-07)
-- โค้ด: api/modules/payments/repository.js บรรทัด 433  ฟังก์ชัน previewSettlement()
-- ค้น: BR-14  (เปิดปุ่ม ab)
-- [SELECT รันได้]
SELECT b.booking_id AS id, b.booking_code AS bookingCode, b.status,  -- รหัส รหัสจอง สถานะ
           DATE_FORMAT(b.check_in_date, '%Y-%m-%d') AS checkIn,  -- วันเช็คอิน
           DATE_FORMAT(b.check_out_date, '%Y-%m-%d') AS checkOut,  -- วันเช็คเอาต์
           CAST(b.room_subtotal_snapshot AS CHAR) AS roomSubtotal,  -- ยอดค่าห้อง
           CAST(b.discount_total_snapshot AS CHAR) AS discountTotal,  -- ยอดส่วนลด
           CAST(b.service_subtotal_snapshot AS CHAR) AS serviceSubtotal,  -- ยอดบริการ
           c.full_name AS customerName, c.phone AS customerPhone,  -- ชื่อและเบอร์ลูกค้า
           (SELECT COUNT(*) FROM BookingRoom br WHERE br.booking_id = b.booking_id) AS roomCount,  -- จำนวนห้อง
           CAST(COALESCE((SELECT SUM(p.amount) FROM Payment p  -- ยอดที่จ่ายค่าห้องแล้ว
             WHERE p.booking_id = b.booking_id AND p.direction = 'IN'  -- ของการจองนี้ เงินเข้า
               AND p.status IN ('VERIFIED', 'APPROVED', 'COMPLETED')  -- ที่ยอมรับแล้ว
               AND p.transaction_type <> 'SERVICE_PAYMENT'), 0) AS CHAR) AS roomPaid,  -- ไม่ใช่ค่าบริการ
           CAST(COALESCE((SELECT SUM(p.amount) FROM Payment p  -- ยอดที่จ่ายค่าบริการแล้ว
             WHERE p.booking_id = b.booking_id AND p.direction = 'IN'  -- ของการจองนี้ เงินเข้า
               AND p.status IN ('VERIFIED', 'APPROVED', 'COMPLETED')  -- ที่ยอมรับแล้ว
               AND p.transaction_type = 'SERVICE_PAYMENT'), 0) AS CHAR) AS servicePaid  -- เฉพาะค่าบริการ
    FROM Booking b JOIN Customer c ON c.customer_id = b.customer_id  -- อ่านการจองด้วย SQL ส่วนต้นสำหรับปิดยอด
WHERE b.booking_code = @booking_code LIMIT 1;

-- ----------------------------------------------------------------------
-- BR-15 หน้าตรวจสลิปของบัญชี (REQ-05)
-- โค้ด: api/modules/payments/repository.js บรรทัด 197  ฟังก์ชัน listAccounting()
-- ค้น: BR-15  (เปิดปุ่ม ab)
-- [SELECT รันได้]
-- ดึงรายการ
SELECT p.payment_id AS id, p.related_payment_id AS relatedPaymentId,  -- รหัส และรายการอ้างอิง
           p.transaction_type AS transactionType, p.direction, p.method,  -- ประเภท ทิศทาง ช่องทาง
           CAST(p.amount AS CHAR) AS amount, p.status,  -- ยอด และสถานะ
           p.submitted_at AS submittedAt, p.verified_at AS verifiedAt,  -- เวลาส่ง และเวลาตรวจ
           p.rejection_reason AS rejectionReason,  -- เหตุผลที่ปฏิเสธ
           b.booking_id AS bookingId, b.booking_code AS bookingCode,  -- รหัสการจอง และรหัสจอง
           b.status AS bookingStatus, b.channel AS bookingChannel,  -- สถานะ และช่องทางการจอง
           DATE_FORMAT(b.check_in_date, '%Y-%m-%d') AS checkIn,  -- วันเช็คอิน
           DATE_FORMAT(b.check_out_date, '%Y-%m-%d') AS checkOut,  -- วันเช็คเอาต์
           c.customer_id AS customerId, c.full_name AS customerName,  -- รหัสและชื่อลูกค้า
           c.email AS customerEmail, c.phone AS customerPhone  -- อีเมล และเบอร์
    FROM Payment p  -- จากตาราง Payment
    JOIN Booking b ON b.booking_id = p.booking_id  -- เชื่อม Booking
    JOIN Customer c ON c.customer_id = b.customer_id  -- SQL ส่วนต้นสำหรับบัญชี
  -- เงื่อนไขกรอง
ORDER BY p.submitted_at DESC, p.payment_id DESC  -- เรียงล่าสุดก่อน
LIMIT 20 OFFSET 0;  -- แบ่งหน้า

-- ----------------------------------------------------------------------
-- BR-16 มัดจำและยอดคงเหลือ (REQ-05)
-- โค้ด: api/modules/bookings/repository.js บรรทัด 494  ฟังก์ชัน getMine()
-- ค้น: BR-16  (เปิดปุ่ม ab)
-- [SELECT รันได้]
-- ชุด 5: ยอดที่จ่ายแล้ว
SELECT COALESCE(SUM(CASE  -- รวมแบบมีเงื่อนไข
         WHEN direction = 'IN' AND status IN ('VERIFIED', 'COMPLETED', 'APPROVED') THEN amount  -- เงินเข้าที่ยอมรับแล้ว บวก
         WHEN direction = 'OUT' AND status IN ('VERIFIED', 'COMPLETED', 'APPROVED') THEN -amount  -- เงินออกที่ยอมรับแล้ว ลบ
         ELSE 0 END), 0) AS paid  -- อย่างอื่นเป็น 0
FROM Payment WHERE booking_id = @booking_id;  -- ของการจองนี้

-- ----------------------------------------------------------------------
-- BR-17 หน้าเลือกบริการเสริม (REQ-08)
-- โค้ด: api/modules/services/repository.js บรรทัด 11  ฟังก์ชัน list()
-- ค้น: BR-17  (เปิดปุ่ม ab)
-- [คัดลอกจากโค้ดได้เลย] ไม่มี ? ให้แทน คัดลอกตั้งแต่ /* BR-... */ จนถึงก่อนเครื่องหมาย ` แล้วรันได้ทันที

-- ----------------------------------------------------------------------
-- BR-18 รายการบริการในใบจอง (REQ-08)
-- โค้ด: api/modules/bookings/repository.js บรรทัด 458  ฟังก์ชัน getMine()
-- ค้น: BR-18  (เปิดปุ่ม ab)
-- [SELECT รันได้]
-- ชุด 3: บริการเสริม
SELECT bs.booking_service_id AS id, bs.service_id AS serviceId,  -- รหัส และรหัสบริการ
       s.name, s.service_kind AS serviceKind, bs.status,  -- ชื่อ ประเภท และสถานะ
       su.booking_room_id AS bookingRoomId, su.usage_date AS usageDate,  -- ห้อง และวันที่ใช้
       TIME_FORMAT(su.start_time, '%H:%i:%s') AS startTime,  -- เวลาเริ่ม
       CAST(CASE WHEN s.service_kind IN ('FITNESS', 'SAUNA')  -- ราคาต่อหน่วย: ฟิตเนส/ซาวน่าใช้ราคาบัตรผ่าน
         THEN s.default_rate ELSE su.unit_price_snapshot END AS CHAR) AS unitPrice,  -- บริการอื่นใช้ราคาที่ล็อกไว้
       su.quantity,  -- จำนวน
       CAST(CAST(CASE WHEN su.service_usage_id = (  -- ยอดเงิน: ถ้าเป็นรายการใช้งานแรก
         SELECT MIN(first_usage.service_usage_id) FROM ServiceUsage first_usage  -- (หารายการ ACTIVE แรก
         WHERE first_usage.booking_service_id = bs.booking_service_id  -- ของบริการนี้
           AND first_usage.status = 'ACTIVE'  -- ที่ยังใช้งาน)
       ) THEN (  -- ให้แสดงยอดรวม
         SELECT COALESCE(SUM(charged.unit_price_snapshot * charged.quantity), 0)  -- รวม ราคา × จำนวน
         FROM ServiceUsage charged  -- จาก ServiceUsage
         WHERE charged.booking_service_id = bs.booking_service_id  -- ของบริการนี้
           AND (charged.status = 'PASS_CHARGE'  -- ที่เป็นการซื้อบัตรผ่าน
             OR (charged.status = 'ACTIVE' AND charged.unit_price_snapshot > 0))  -- หรือรายการที่มีราคา
       ) ELSE 0 END AS DECIMAL(12,2)) AS CHAR) AS amount  -- ไม่งั้นเป็น 0 (กันนับยอดซ้ำ)
FROM BookingService bs  -- จาก BookingService
JOIN Service s ON s.service_id = bs.service_id  -- เชื่อม Service
LEFT JOIN ServiceUsage su ON su.booking_service_id = bs.booking_service_id  -- LEFT JOIN รายการใช้งาน
WHERE bs.booking_id = @booking_id AND su.status = 'ACTIVE'  -- ของการจองนี้ ที่ยังใช้งาน
ORDER BY bs.booking_service_id, su.usage_date, su.booking_room_id;  -- เรียงตามบริการ วันที่ ห้อง

-- ----------------------------------------------------------------------
-- BR-19 แผงงานแยกตามบทบาท (REQ-12)
-- โค้ด: api/modules/auth/repository.js บรรทัด 54  ฟังก์ชัน findEmployeeByEmail()
-- ค้น: BR-19  (เปิดปุ่ม ab)
-- [SELECT รันได้]
-- SQL ส่วนต้นของพนักงาน
SELECT employee_id AS id, 'employee' AS type, name,  -- รหัส ชนิดผู้ใช้ employee และชื่อ
       email, department_name AS departmentName, role_name AS roleName,  -- อีเมล แผนก และตำแหน่ง
       password_hash AS passwordHash, active  -- รหัสผ่านที่ hash และสถานะใช้งาน
FROM Employee WHERE email = @employee_email LIMIT 1;

-- ----------------------------------------------------------------------
-- BR-20 หน้าจัดการพนักงาน (REQ-12)
-- โค้ด: api/modules/employees/repository.js บรรทัด 29  ฟังก์ชัน update()
-- ค้น: BR-20  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- UPDATE Employee SET department_name=@department,role_name=@role,name=@name,email=@email,active=@active WHERE employee_id=@id;
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT employee_id, name, email, department_name, role_name, active FROM Employee ORDER BY employee_id;

-- ----------------------------------------------------------------------
-- BR-21 ข้อมูลพนักงานในระบบ (REQ-12)
-- โค้ด: api/modules/employees/repository.js บรรทัด 10  ฟังก์ชัน list()
-- ค้น: BR-21  (เปิดปุ่ม ab)
-- [SELECT รันได้]
SELECT employee_id AS id,department_name AS department,LOWER(role_name) AS role,name,email,active FROM Employee ORDER BY employee_id LIMIT 20 OFFSET 0;

-- ----------------------------------------------------------------------
-- BR-22 ชื่อผู้ทำในทุกรายการ (REQ-12)
-- โค้ด: api/modules/auth/repository.js บรรทัด 172  ฟังก์ชัน writeAudit()
-- ค้น: BR-22  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- INSERT INTO AuditLog  -- ลงตาราง AuditLog
--   (entity_type, entity_id, action, actor_type,  -- คอลัมน์ประเภทข้อมูล รหัส การกระทำ ชนิดผู้ทำ
--    actor_customer_id, actor_employee_id, before_data, after_data, reason)  -- รหัสผู้ทำ ข้อมูลก่อน/หลัง และเหตุผล
-- VALUES (@entity_type, @entity_id, @action, @actor_type, @customer_id, @employee_id, @before, @after, @reason);
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT audit_log_id, entity_type, entity_id, action, actor_type, actor_customer_id, actor_employee_id, created_at FROM AuditLog ORDER BY audit_log_id DESC LIMIT 10;

-- ----------------------------------------------------------------------
-- BR-23 หน้าประวัติของฝ่ายบริหาร (REQ-12)
-- โค้ด: api/modules/audit/repository.js บรรทัด 21  ฟังก์ชัน list()
-- ค้น: BR-23  (เปิดปุ่ม ab)
-- [SELECT รันได้]
SELECT audit_log_id AS id,entity_type AS entityType,entity_id AS entityId,action,actor_type AS actorType,actor_customer_id AS actorCustomerId,actor_employee_id AS actorEmployeeId,before_data AS beforeData,after_data AS afterData,reason,created_at AS createdAt FROM AuditLog  ORDER BY audit_log_id DESC LIMIT 20 OFFSET 0;

-- ----------------------------------------------------------------------
-- BR-24 ล็อกอินก่อนจองออนไลน์ (REQ-03)
-- โค้ด: api/modules/auth/repository.js บรรทัด 46  ฟังก์ชัน findCustomerByEmail()
-- ค้น: BR-24  (เปิดปุ่ม ab)
-- [SELECT รันได้]
-- SQL ส่วนต้นของลูกค้า
SELECT customer_id AS id, 'customer' AS type, full_name AS fullName,  -- รหัส ชนิดผู้ใช้ customer และชื่อ
       email, phone, identity_type AS identityType,  -- อีเมล เบอร์โทร ประเภทเอกสาร
       identity_number AS identityNumber, password_hash AS passwordHash,  -- เลขเอกสาร และรหัสผ่านที่ hash
       member_status AS memberStatus, registered_at AS registeredAt, active  -- สถานะสมาชิก เวลาสมัคร สถานะใช้งาน
FROM Customer WHERE email = @customer_email LIMIT 1;

-- ----------------------------------------------------------------------
-- BR-25 ฟอร์มข้อมูลผู้จอง (REQ-03)
-- โค้ด: api/modules/auth/repository.js บรรทัด 11  ฟังก์ชัน createCustomer()
-- ค้น: BR-25  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- INSERT INTO Customer  -- ลงตาราง Customer
--   (full_name, email, phone, identity_type, identity_number,  -- คอลัมน์ชื่อ อีเมล เบอร์โทร ประเภทและเลขบัตร
--    password_hash, member_status, registered_at, active)  -- รหัสผ่านที่ hash แล้ว สถานะสมาชิก เวลาสมัคร และสถานะใช้งาน
-- VALUES (@full_name, @email, @phone, @identity_type, @identity_number, @password_hash, 'ACTIVE', CURRENT_TIMESTAMP, TRUE);
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT customer_id, full_name, email, phone, member_status, registered_at FROM Customer ORDER BY customer_id DESC LIMIT 5;

-- ----------------------------------------------------------------------
-- BR-26 ฟอร์มผู้ร่วมทริป (REQ-09)
-- โค้ด: api/modules/tours/repository.js บรรทัด 112  ฟังก์ชัน add()
-- ค้น: BR-26  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- -- เพิ่มการจองทัวร์
-- INSERT INTO TourReservation  -- ลงตาราง TourReservation
--   (booking_id, tour_round_id, participant_code, participant_name,  -- คอลัมน์ การจอง รอบ รหัสและชื่อผู้เข้าร่วม
--    usage_sequence_for_day, unit_price_snapshot, status)  -- ลำดับครั้งในวัน ราคาที่ล็อกไว้ และสถานะ
-- VALUES (@booking_id, @tour_round_id, @participant_code, @participant_name, @sequence, @unit_price, @reservation_status);  -- ค่าทั้ง 7 ช่อง
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT tour_reservation_id, booking_id, tour_round_id, participant_code, participant_name, usage_sequence_for_day, unit_price_snapshot, status FROM TourReservation ORDER BY tour_reservation_id DESC LIMIT 10;

-- ----------------------------------------------------------------------
-- BR-27 กันห้องตั้งแต่กดจอง (REQ-02)
-- โค้ด: api/modules/bookings/repository.js บรรทัด 67  ฟังก์ชัน createCustomerBooking()
-- ค้น: BR-27  (เปิดปุ่ม ab)
-- ใช้ query เดียวกับ BR-10 ด้านบน

-- ----------------------------------------------------------------------
-- BR-28 ปุ่มจัดห้องของ Superadmin (REQ-07)
-- โค้ด: api/modules/stays/repository.js บรรทัด 67  ฟังก์ชัน assign()
-- ค้น: BR-28  (เปิดปุ่ม ab)
-- ใช้ query เดียวกับ BR-11 ด้านบน

-- ----------------------------------------------------------------------
-- BR-29 ปุ่มเปลี่ยนห้อง (REQ-07)
-- โค้ด: api/modules/stays/repository.js บรรทัด 63  ฟังก์ชัน assign()
-- ค้น: BR-29  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- UPDATE RoomAssignment SET effective_to = effective_from WHERE assignment_id = @id;
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT ra.assignment_id, br.booking_id, ra.booking_room_id, ra.room_id, ra.effective_from, ra.effective_to, ra.reason FROM RoomAssignment ra JOIN BookingRoom br ON br.booking_room_id = ra.booking_room_id WHERE br.booking_id = @booking_id ORDER BY ra.assignment_id;

-- ----------------------------------------------------------------------
-- BR-30 ย้ายห้องฉุกเฉิน (REQ-07)
-- โค้ด: api/modules/stays/repository.js บรรทัด 177  ฟังก์ชัน requestEmergencyMove()
-- ค้น: BR-30  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- -- สร้างคำขอย้ายห้อง
-- INSERT INTO RoomAssignment  -- ลงตาราง RoomAssignment
--   (booking_room_id, room_id, assigned_by, effective_from, effective_to, reason)  -- คอลัมน์ที่บันทึก
-- VALUES (@booking_room_id, @room_id, @id, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, @reason);  -- วันเริ่ม = วันสิ้นสุด (ยังไม่มีผลจนกว่าจะอนุมัติ)
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT entity_id AS assignment_id, action, reason, created_at FROM AuditLog WHERE action LIKE 'EMERGENCY_MOVE%' ORDER BY audit_log_id DESC LIMIT 10;

-- ----------------------------------------------------------------------
-- BR-31 Walk-in (REQ-07)
-- โค้ด: api/modules/bookings/repository.js บรรทัด 771  ฟังก์ชัน assignPhysicalRooms()
-- ค้น: BR-31  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- -- บันทึกการจัดห้อง
-- INSERT INTO RoomAssignment  -- ลงตาราง RoomAssignment
--   (booking_room_id, room_id, assigned_by, effective_from, effective_to, reason)  -- คอลัมน์ที่บันทึก
-- VALUES (@id, @room_id, @id, @check_in, @check_out, 'Walk-in assignment');  -- เหตุผล Walk-in assignment
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT b.booking_code, b.channel, ra.room_id, ra.effective_from, ra.effective_to, ra.reason FROM RoomAssignment ra JOIN BookingRoom br ON br.booking_room_id = ra.booking_room_id JOIN Booking b ON b.booking_id = br.booking_id WHERE b.channel = 'WALK_IN' ORDER BY ra.assignment_id DESC LIMIT 5;

-- ----------------------------------------------------------------------
-- BR-33 สรุปยอดในหน้าจอง (REQ-04)
-- โค้ด: api/modules/bookings/repository.js บรรทัด 37  ฟังก์ชัน createCustomerBooking()
-- ค้น: BR-33  (เปิดปุ่ม ab)
-- ใช้ query เดียวกับ BR-9 ด้านบน

-- ----------------------------------------------------------------------
-- BR-34 ตัวเลือกมัดจำ 20/40/100% (REQ-04)
-- โค้ด: api/modules/bookings/repository.js บรรทัด 37  ฟังก์ชัน createCustomerBooking()
-- ค้น: BR-34  (เปิดปุ่ม ab)
-- ใช้ query เดียวกับ BR-9 ด้านบน

-- ----------------------------------------------------------------------
-- BR-35 เก็บยอดตอน Check-in (REQ-05)
-- โค้ด: api/modules/payments/repository.js บรรทัด 505  ฟังก์ชัน settleStay()
-- ค้น: BR-35  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- -- บันทึกการชำระ
-- INSERT INTO Payment  -- ลงตาราง Payment
--   (booking_id, transaction_type, direction, method, amount,  -- คอลัมน์ การจอง ประเภท ทิศทาง ช่องทาง ยอด
--    status, proof_reference, submitted_at, auto_check_result, idempotency_key)  -- สถานะ หลักฐาน เวลาส่ง ผลตรวจ key
-- VALUES (@booking_id, @transaction_type, 'IN', @method, @amount, 'SUBMITTED', @proof_reference, CURRENT_TIMESTAMP, '{}', @idempotency_key);  -- เงินเข้า สถานะ SUBMITTED (รอบัญชีตรวจ)
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT payment_id, booking_id, transaction_type, method, amount, status, submitted_at FROM Payment WHERE transaction_type IN ('BALANCE','SERVICE_PAYMENT') ORDER BY payment_id DESC LIMIT 10;

-- ----------------------------------------------------------------------
-- BR-36 อัปโหลดสลิปและบัญชีตรวจ (REQ-05)
-- โค้ด: api/modules/payments/repository.js บรรทัด 42  ฟังก์ชัน submitInitialProof()
-- ค้น: BR-36  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- -- บันทึกการชำระใหม่
-- INSERT INTO Payment  -- ลงตาราง Payment
--   (booking_id, transaction_type, direction, method, amount, status,  -- คอลัมน์ การจอง ประเภท ทิศทาง ช่องทาง ยอด สถานะ
--    proof_reference, submitted_at, idempotency_key)  -- หลักฐาน เวลาส่ง และ key
-- VALUES (@booking_id, @transaction_type, 'IN', 'BANK_TRANSFER', @amount, 'SUBMITTED', @proof_reference, CURRENT_TIMESTAMP, @idempotency_key);  -- เงินเข้า (IN) ผ่านการโอน สถานะ SUBMITTED
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT payment_id, booking_id, transaction_type, direction, method, amount, status, proof_reference, submitted_at FROM Payment ORDER BY payment_id DESC LIMIT 10;

-- ----------------------------------------------------------------------
-- BR-37 นับเวลากันห้องในใบจอง (REQ-05)
-- โค้ด: api/modules/bookings/repository.js บรรทัด 37  ฟังก์ชัน createCustomerBooking()
-- ค้น: BR-37  (เปิดปุ่ม ab)
-- ใช้ query เดียวกับ BR-9 ด้านบน

-- ----------------------------------------------------------------------
-- BR-38 สถานะรอตรวจสอบ (REQ-05)
-- โค้ด: api/modules/payments/repository.js บรรทัด 290  ฟังก์ชัน decide()
-- ค้น: BR-38  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- -- อัปเดตการจอง
-- UPDATE Booking  -- ตาราง Booking
-- SET status = 'PENDING_PAYMENT', status_changed_at = CURRENT_TIMESTAMP,  -- กลับเป็น PENDING_PAYMENT
--     status_changed_by = @employee_id,  -- ผู้เปลี่ยน
--     hold_expires_at = DATE_ADD(CURRENT_TIMESTAMP, INTERVAL 30 MINUTE)  -- ให้เวลาส่งหลักฐานใหม่ 30 นาที
-- WHERE booking_id = @booking_id;  -- ตามรหัส
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT p.payment_id, p.status, p.rejection_reason, b.booking_code, b.status AS booking_status, b.hold_expires_at FROM Payment p JOIN Booking b ON b.booking_id = p.booking_id WHERE p.status = 'REJECTED' ORDER BY p.payment_id DESC LIMIT 5;

-- ----------------------------------------------------------------------
-- BR-40 รวบเก็บเงินตอน Check-out (REQ-08)
-- โค้ด: api/modules/payments/repository.js บรรทัด 505  ฟังก์ชัน settleStay()
-- ค้น: BR-40  (เปิดปุ่ม ab)
-- ใช้ query เดียวกับ BR-35 ด้านบน

-- ----------------------------------------------------------------------
-- BR-41 สระว่ายน้ำรวมค่าห้อง ไม่คิดเงินเพิ่ม (REQ-08)
-- โค้ด: api/modules/services/repository.js บรรทัด 11  ฟังก์ชัน list()
-- ค้น: BR-41  (เปิดปุ่ม ab)
-- ใช้ query เดียวกับ BR-17 ด้านบน

-- ----------------------------------------------------------------------
-- BR-42 หน้าจองรอบใช้บริการ (REQ-08)
-- โค้ด: api/modules/services/repository.js บรรทัด 51  ฟังก์ชัน listRounds()
-- ค้น: BR-42  (เปิดปุ่ม ab)
-- [SELECT รันได้]
-- นับจำนวนคนที่จองแล้วในแต่ละรอบเวลาของวันนั้น
SELECT TIME_FORMAT(su.start_time, '%H:%i:%s') AS startTime,  -- เวลาเริ่มรอบ
       SUM(su.quantity) AS reserved  -- รวมจำนวนคน
FROM ServiceUsage su  -- จาก ServiceUsage
JOIN BookingService bs ON bs.booking_service_id = su.booking_service_id  -- เชื่อม BookingService
JOIN Booking b ON b.booking_id = bs.booking_id  -- เชื่อม Booking
WHERE bs.service_id = @facility_service_id AND bs.status = 'SELECTED'  -- บริการนี้ที่ยังถูกเลือกอยู่
  AND su.usage_date = @check_in AND su.status = 'ACTIVE'  -- วันนั้นและยังใช้งานอยู่
  AND ((b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > CURRENT_TIMESTAMP)  -- การจองที่รอจ่ายและยังไม่หมดเวลา
    OR b.status IN ('PAYMENT_REVIEW', 'CONFIRMED', 'LATE_ARRIVAL', 'CHECKED_IN'))  -- หรือสถานะที่ยังมีผล
GROUP BY su.start_time;  -- จัดกลุ่มตามเวลาเริ่ม

-- ----------------------------------------------------------------------
-- BR-43 เลือกวันอาหารเช้า (REQ-08)
-- โค้ด: api/modules/bookings/repository.js บรรทัด 121  ฟังก์ชัน createCustomerBooking()
-- ค้น: BR-43  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- -- บันทึกการใช้บริการ
-- INSERT INTO ServiceUsage  -- ลงตาราง ServiceUsage
--   (booking_service_id, booking_room_id, usage_date,  -- คอลัมน์ บริการ ห้อง วันที่
--    unit_price_snapshot, quantity, status)  -- ราคา จำนวน สถานะ
-- VALUES (@insert_id, @id, @check_in, @breakfast_daily_rate, 1, 'ACTIVE');  -- จำนวน 1 สถานะ ACTIVE
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT bs.booking_id, su.booking_room_id, su.usage_date, su.unit_price_snapshot, su.quantity, su.status FROM ServiceUsage su JOIN BookingService bs ON bs.booking_service_id = su.booking_service_id WHERE bs.service_id = 1 ORDER BY su.service_usage_id DESC LIMIT 10;

-- ----------------------------------------------------------------------
-- BR-44 ชุดบริการเดียวทั้งใบจอง (REQ-08)
-- โค้ด: api/modules/services/repository.js บรรทัด 262  ฟังก์ชัน createService()
-- ค้น: BR-44  (เปิดปุ่ม ab)
-- [SELECT รันได้]
-- ตรวจว่าเลือกบริการเดียวกันซ้ำหรือไม่
SELECT COUNT(*) AS count  -- นับจำนวน
FROM BookingService bs JOIN ServiceUsage su ON su.booking_service_id = bs.booking_service_id  -- จาก BookingService เชื่อม ServiceUsage
WHERE bs.booking_id = @booking_id AND bs.service_id = @facility_service_id AND bs.status = 'SELECTED'  -- การจองเดียวกัน บริการเดียวกัน ที่ยังเลือกอยู่
  AND su.booking_room_id = @booking_room_id AND su.status = 'ACTIVE'  -- ห้องเดียวกัน ยังใช้งาน
  AND (su.usage_date <=> @check_in) AND (su.start_time <=> @start_time);  -- วันและเวลาเดียวกัน (<=> เทียบได้แม้เป็น NULL)

-- ----------------------------------------------------------------------
-- BR-45 ต้อนรับเพิ่มบริการหลัง Check-in (REQ-08)
-- โค้ด: api/modules/services/repository.js บรรทัด 130  ฟังก์ชัน addStaff()
-- ค้น: BR-45  (เปิดปุ่ม ab)
-- [SELECT รันได้]
-- ตรวจว่า idempotency key นี้เคยใช้แล้วหรือยัง (ดูจาก AuditLog)
SELECT after_data AS resultData  -- ข้อมูลผลลัพธ์ที่เคยบันทึก
FROM AuditLog  -- จากตาราง AuditLog
WHERE entity_type = 'BookingServiceRequest'  -- ประเภท BookingServiceRequest
  AND action = 'STAFF_SERVICE_ADDED'  -- การกระทำ STAFF_SERVICE_ADDED
  AND JSON_UNQUOTE(JSON_EXTRACT(after_data, '$.idempotencyKey')) = @idempotency_key  -- ที่ key ใน JSON ตรงกัน
ORDER BY audit_log_id DESC LIMIT 1 FOR UPDATE;  -- เอาล่าสุด 1 แถวและล็อก

-- ----------------------------------------------------------------------
-- BR-46 หน้าจองทริป (REQ-09)
-- โค้ด: api/modules/tours/repository.js บรรทัด 11  ฟังก์ชัน listRounds()
-- ค้น: BR-46  (เปิดปุ่ม ab)
-- [SELECT รันได้]
-- ดึงรอบทัวร์พร้อมจำนวนที่นั่งคงเหลือ
SELECT tr.tour_round_id AS id, tr.service_id AS serviceId, s.name,  -- รหัสรอบ รหัสบริการ และชื่อทัวร์
       DATE_FORMAT(tr.tour_date, '%Y-%m-%d') AS tourDate,  -- วันที่ทัวร์ในรูปแบบ YYYY-MM-DD
       TIME_FORMAT(tr.start_time, '%H:%i:%s') AS startTime,  -- เวลาเริ่มในรูปแบบ HH:MM:SS
       tr.capacity, tr.status, CAST(s.default_rate AS CHAR) AS baseRate,  -- ความจุ สถานะ และราคาฐาน
       tr.capacity - (  -- ที่นั่งคงเหลือ = ความจุ ลบ
         SELECT COUNT(*) FROM TourReservation reservation  -- จำนวนการจองทัวร์ในรอบนี้
         JOIN Booking b ON b.booking_id = reservation.booking_id  -- เชื่อมกับ Booking เพื่อดูสถานะการจอง
         WHERE reservation.tour_round_id = tr.tour_round_id  -- เฉพาะรอบนี้
           AND reservation.status <> 'CANCELLED'  -- ไม่นับที่ยกเลิก
           AND ((b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > CURRENT_TIMESTAMP)  -- นับการจองที่รอจ่ายและยังไม่หมดเวลาถือ
             OR b.status IN ('PAYMENT_REVIEW','CONFIRMED','LATE_ARRIVAL','CHECKED_IN'))  -- หรือการจองที่ยังมีผล
       ) AS remainingSeats  -- ตั้งชื่อผลลัพธ์ว่า remainingSeats
FROM TourRound tr JOIN Service s ON s.service_id = tr.service_id  -- จาก TourRound เชื่อมกับ Service
WHERE tr.tour_date BETWEEN @tour_from AND @tour_to AND tr.status = 'OPEN' AND s.active = TRUE AND s.visible = TRUE  -- ในช่วงวันที่ที่ขอ เฉพาะรอบเปิด และทัวร์ที่เปิดใช้และแสดงผล
ORDER BY tr.tour_date, tr.start_time, tr.tour_round_id;  -- เรียงตามวัน เวลา และรหัส

-- ----------------------------------------------------------------------
-- BR-47 รอบสร้างอัตโนมัติ (REQ-09)
-- โค้ด: api/modules/tours/repository.js บรรทัด 51  ฟังก์ชัน ensureScheduledRounds()
-- ค้น: BR-47  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- -- เพิ่มรอบทั้งหมดในคำสั่งเดียว
-- INSERT IGNORE INTO TourRound  -- INSERT IGNORE = ถ้ารอบนั้นมีอยู่แล้ว (ซ้ำ) ให้ข้ามไป
--   (service_id, tour_date, start_time, capacity, status, created_by)  -- คอลัมน์ที่จะบันทึก
-- VALUES (@tour_service_id, @tour_from, @start_time, @capacity, 'OPEN', NULL);  -- ชุดค่าที่สร้างไว้
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT tour_round_id, service_id, tour_date, start_time, capacity, status FROM TourRound WHERE tour_date BETWEEN @tour_from AND @tour_to ORDER BY tour_date, start_time;

-- ----------------------------------------------------------------------
-- BR-48 แสดงที่ว่างแต่ละรอบ (REQ-09)
-- โค้ด: api/modules/tours/repository.js บรรทัด 11  ฟังก์ชัน listRounds()
-- ค้น: BR-48  (เปิดปุ่ม ab)
-- ใช้ query เดียวกับ BR-46 ด้านบน

-- ----------------------------------------------------------------------
-- BR-49 แสดงราคาเป็น ฟรี (REQ-09)
-- โค้ด: api/modules/tours/repository.js บรรทัด 166  ฟังก์ชัน addParty()
-- ค้น: BR-49  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- -- เพิ่มการจองทัวร์
-- INSERT INTO TourReservation  -- ลงตาราง TourReservation
--   (booking_id, tour_round_id, participant_code, participant_name,  -- คอลัมน์การจอง รอบ รหัสและชื่อ
--    usage_sequence_for_day, unit_price_snapshot, status)  -- ลำดับครั้ง ราคา และสถานะ
-- VALUES (@booking_id, @tour_round_id, @participant_code, NULL, 1, 0.00, @status);  -- ไม่มีชื่อ ลำดับ 1 ราคา 0.00
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT tour_reservation_id, booking_id, tour_round_id, participant_code, participant_name, usage_sequence_for_day, unit_price_snapshot, status FROM TourReservation ORDER BY tour_reservation_id DESC LIMIT 10;

-- ----------------------------------------------------------------------
-- BR-50 จองไม่ครบถือว่าไม่สำเร็จ (REQ-09)
-- โค้ด: api/modules/tours/repository.js บรรทัด 152  ฟังก์ชัน addParty()
-- ค้น: BR-50  (เปิดปุ่ม ab)
-- [SELECT รันได้]
-- นับที่นั่งที่ถูกจองแล้วในรอบนี้
SELECT COUNT(*) AS count FROM TourReservation reservation  -- นับการจองทัวร์
JOIN Booking b ON b.booking_id = reservation.booking_id  -- เชื่อมกับ Booking
WHERE reservation.tour_round_id = @tour_round_id AND reservation.status <> 'CANCELLED'  -- ในรอบนี้และยังไม่ยกเลิก
  AND ((b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > CURRENT_TIMESTAMP)  -- การจองที่รอจ่ายและยังไม่หมดเวลา
    OR b.status IN ('PAYMENT_REVIEW','CONFIRMED','LATE_ARRIVAL','CHECKED_IN'));  -- หรือการจองที่ยังมีผล

-- ----------------------------------------------------------------------
-- BR-51 ยอดชำระไม่เปลี่ยน (REQ-09)
-- โค้ด: api/modules/tours/repository.js บรรทัด 229  ฟังก์ชัน addAmount()
-- ค้น: BR-51  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- UPDATE Booking SET service_subtotal_snapshot = service_subtotal_snapshot + @amount, total_snapshot = total_snapshot + @amount WHERE booking_id = @booking_id;
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT booking_code, service_subtotal_snapshot, total_snapshot FROM Booking WHERE booking_id = @booking_id;

-- ----------------------------------------------------------------------
-- BR-52 ยกเลิกรอบทริป (REQ-09)
-- โค้ด: api/modules/tours/repository.js บรรทัด 204  ฟังก์ชัน cancel()
-- ค้น: BR-52  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- UPDATE TourReservation SET status = 'CANCELLED' WHERE tour_reservation_id = @tour_reservation_id;
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT tour_reservation_id, booking_id, tour_round_id, status FROM TourReservation WHERE status = 'CANCELLED' ORDER BY tour_reservation_id DESC LIMIT 5;

-- ----------------------------------------------------------------------
-- BR-53 หน้าจัดการโปรโมชั่น (REQ-04)
-- โค้ด: api/modules/promotions/repository.js บรรทัด 8  ฟังก์ชัน listPromotions()
-- ค้น: BR-53  (เปิดปุ่ม ab)
-- [SELECT รันได้]
-- SQL ส่วนต้นของโปรโมชัน
SELECT promotion_id AS id, code, name, CAST(discount_percent AS CHAR) AS discountPercent,  -- รหัส โค้ด ชื่อ และเปอร์เซ็นต์ส่วนลด (เป็นข้อความ)
       priority, valid_from AS validFrom, valid_until AS validUntil, active,  -- ลำดับความสำคัญ ช่วงวันที่ใช้ได้ และสถานะ
       created_by AS createdBy, created_at AS createdAt, updated_at AS updatedAt  -- ผู้สร้าง เวลาสร้างและแก้ไข
FROM Promotion ORDER BY priority, id;

-- ----------------------------------------------------------------------
-- BR-54 คำนวณส่วนลดทีละชั้น (REQ-04)
-- โค้ด: api/modules/bookings/repository.js บรรทัด 96  ฟังก์ชัน createCustomerBooking()
-- ค้น: BR-54  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- -- บันทึกโปรโมชันในการจอง
-- INSERT INTO BookingPromotion  -- ลงตาราง BookingPromotion
--   (booking_id, promotion_id, sequence_no, percent_snapshot,  -- คอลัมน์ การจอง โปรโมชัน ลำดับ เปอร์เซ็นต์
--    base_amount_before, discount_amount, base_amount_after)  -- ยอดก่อนลด ส่วนลด ยอดหลังลด
-- VALUES (@booking_id, @id, @sequence, @percent, @base_before, @discount_amount, @base_after);  -- ค่าทั้ง 7 ช่อง
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT booking_id, promotion_id, sequence_no, percent_snapshot, base_amount_before, discount_amount, base_amount_after FROM BookingPromotion ORDER BY booking_id DESC, sequence_no LIMIT 10;

-- ----------------------------------------------------------------------
-- BR-55 ส่วนลดติดอยู่กับใบจอง (REQ-04)
-- โค้ด: api/modules/bookings/repository.js บรรทัด 484  ฟังก์ชัน getMine()
-- ค้น: BR-55  (เปิดปุ่ม ab)
-- [SELECT รันได้]
-- ชุด 4: โปรโมชันที่ใช้
SELECT bp.sequence_no AS sequence, p.code,  -- ลำดับ และโค้ด
       CAST(bp.percent_snapshot AS CHAR) AS percent,  -- เปอร์เซ็นต์
       CAST(bp.base_amount_before AS CHAR) AS baseBefore,  -- ยอดก่อนลด
       CAST(bp.discount_amount AS CHAR) AS discountAmount,  -- ส่วนลด
       CAST(bp.base_amount_after AS CHAR) AS baseAfter  -- ยอดหลังลด
FROM BookingPromotion bp JOIN Promotion p ON p.promotion_id = bp.promotion_id  -- จาก BookingPromotion เชื่อม Promotion
WHERE bp.booking_id = @booking_id ORDER BY bp.sequence_no;  -- ของการจองนี้ เรียงตามลำดับ

-- ----------------------------------------------------------------------
-- BR-56 ปุ่มยกเลิกก่อนวันเข้าพัก (REQ-06)
-- โค้ด: api/modules/bookings/repository.js บรรทัด 569  ฟังก์ชัน cancelMine()
-- ค้น: BR-56  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- -- อัปเดตการจอง
-- UPDATE Booking  -- ตาราง Booking
-- SET status = 'CANCELLED', status_changed_at = CURRENT_TIMESTAMP  -- สถานะ CANCELLED และเวลาเปลี่ยน
-- WHERE booking_id = @booking_id;  -- ตามรหัส
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT booking_code, status, status_changed_at FROM Booking WHERE status = 'CANCELLED' ORDER BY status_changed_at DESC LIMIT 5;

-- ----------------------------------------------------------------------
-- BR-57 ระบบห้ามยกเลิกย้อนหลัง No-show ไม่คืนเงิน (REQ-06)
-- โค้ด: api/modules/stays/repository.js บรรทัด 151  ฟังก์ชัน noShow()
-- ค้น: BR-57  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- -- อัปเดตการจอง
-- UPDATE Booking SET status = 'NO_SHOW', status_changed_at = CURRENT_TIMESTAMP,  -- สถานะ NO_SHOW และเวลาเปลี่ยน
--   status_changed_by = @id WHERE booking_id = @booking_id;  -- ผู้เปลี่ยน ตามรหัสการจอง
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT booking_code, status, status_changed_at, status_changed_by FROM Booking WHERE status = 'NO_SHOW';

-- ----------------------------------------------------------------------
-- BR-58 ยกเลิกบริการเสริม (REQ-06)
-- โค้ด: api/modules/services/repository.js บรรทัด 115  ฟังก์ชัน cancelCustomer()
-- ค้น: BR-58  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- UPDATE BookingService SET status = 'CANCELLED' WHERE booking_service_id = @booking_service_id;
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT booking_service_id, booking_id, service_id, status FROM BookingService WHERE status = 'CANCELLED' ORDER BY booking_service_id DESC LIMIT 5;

-- ----------------------------------------------------------------------
-- BR-59 ทริปไม่มียอดคืน (REQ-06)
-- โค้ด: api/modules/tours/repository.js บรรทัด 191  ฟังก์ชัน cancel()
-- ค้น: BR-59  (เปิดปุ่ม ab)
-- [SELECT รันได้]
-- อ่านการจองทัวร์พร้อมสถานะการจองห้อง
SELECT reservation.tour_reservation_id AS id, reservation.status,  -- รหัสและสถานะการจองทัวร์
       CAST(reservation.unit_price_snapshot AS CHAR) AS unitPrice,  -- ราคาที่ล็อกไว้
       b.status AS bookingStatus, b.hold_expires_at AS holdExpiresAt  -- สถานะการจองห้อง และเวลาหมดการถือ
FROM TourReservation reservation JOIN Booking b ON b.booking_id = reservation.booking_id  -- จาก TourReservation เชื่อมกับ Booking
WHERE reservation.tour_reservation_id = @tour_reservation_id AND reservation.booking_id = @booking_id AND b.customer_id = @customer_id FOR UPDATE;  -- ตามรหัส การจอง และลูกค้า พร้อมล็อก

-- ----------------------------------------------------------------------
-- BR-60 คำขอคืนเงินรายการเดียว (REQ-06)
-- โค้ด: api/modules/refunds/repository.js บรรทัด 15  ฟังก์ชัน request()
-- ค้น: BR-60  (เปิดปุ่ม ab)
-- [SELECT รันได้]
SELECT COALESCE(SUM(amount), 0) AS amount FROM Payment  -- รวมยอดที่ขอคืนไปแล้วจากรายการนี้
WHERE related_payment_id = @payment_id AND transaction_type = 'REFUND_REQUEST' AND status IN ('PENDING','APPROVED','COMPLETED') FOR UPDATE;

-- ----------------------------------------------------------------------
-- BR-61 3 หน้าจอ ขอ อนุมัติ จ่าย: ขอคืนเงิน (REQ-06)
-- โค้ด: api/modules/refunds/repository.js บรรทัด 20  ฟังก์ชัน request()
-- ค้น: BR-61  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- INSERT INTO Payment  -- สร้างคำขอคืนเงินเป็นแถวใหม่ใน Payment
-- (related_payment_id, booking_id, transaction_type, direction, amount, status,  -- คอลัมน์: อ้างอิงรายการต้นทาง การจอง ประเภท ทิศทาง ยอด สถานะ
--  submitted_at, requested_by, requested_at, request_reason)  -- เวลาส่ง ผู้ขอ เวลาขอ และเหตุผล
-- VALUES (@payment_id, @booking_id, 'REFUND_REQUEST', 'NONE', @amount, 'PENDING', CURRENT_TIMESTAMP, @employee_id, CURRENT_TIMESTAMP, @reason);
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT payment_id, related_payment_id, booking_id, transaction_type, direction, amount, status, request_reason, approved_by, processed_at FROM Payment WHERE transaction_type IN ('REFUND_REQUEST','REFUND_PAYOUT') ORDER BY payment_id DESC LIMIT 10;

-- ----------------------------------------------------------------------
-- BR-61 3 หน้าจอ ขอ อนุมัติ จ่าย: อนุมัติ (REQ-06)
-- โค้ด: api/modules/refunds/repository.js บรรทัด 41  ฟังก์ชัน decide()
-- ค้น: BR-61  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- UPDATE Payment SET status = 'APPROVED', approved_by = @employee_id, approved_at = CURRENT_TIMESTAMP WHERE payment_id = @refund_id;
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT payment_id, related_payment_id, booking_id, transaction_type, direction, amount, status, request_reason, approved_by, processed_at FROM Payment WHERE transaction_type IN ('REFUND_REQUEST','REFUND_PAYOUT') ORDER BY payment_id DESC LIMIT 10;

-- ----------------------------------------------------------------------
-- BR-61 3 หน้าจอ ขอ อนุมัติ จ่าย: จ่ายคืน (REQ-06)
-- โค้ด: api/modules/refunds/repository.js บรรทัด 61  ฟังก์ชัน payout()
-- ค้น: BR-61  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- INSERT INTO Payment  -- เพิ่มแถวการจ่ายเงินออก
-- (related_payment_id, booking_id, transaction_type, direction, method, amount, status,  -- คอลัมน์: อ้างอิงคำขอ การจอง ประเภท ทิศทาง ช่องทาง ยอด สถานะ
--  submitted_at, verified_at, processed_by, processed_at, idempotency_key)  -- เวลาส่ง เวลาตรวจ ผู้จ่าย เวลาจ่าย และ idempotency key
-- VALUES (@refund_id, @booking_id, 'REFUND_PAYOUT', 'OUT', @method, @amount, 'COMPLETED', CURRENT_TIMESTAMP,  -- ค่า: REFUND_PAYOUT ทิศทาง OUT สถานะ COMPLETED
--         CURRENT_TIMESTAMP, @employee_id, CURRENT_TIMESTAMP, @idempotency_key);
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT payment_id, related_payment_id, booking_id, transaction_type, direction, amount, status, request_reason, approved_by, processed_at FROM Payment WHERE transaction_type IN ('REFUND_REQUEST','REFUND_PAYOUT') ORDER BY payment_id DESC LIMIT 10;

-- ----------------------------------------------------------------------
-- BR-62 ปุ่ม No-show ของต้อนรับ (REQ-07)
-- โค้ด: api/modules/stays/repository.js บรรทัด 151  ฟังก์ชัน noShow()
-- ค้น: BR-62  (เปิดปุ่ม ab)
-- ใช้ query เดียวกับ BR-57 ด้านบน

-- ----------------------------------------------------------------------
-- BR-63 แจ้งมาถึงล่าช้า (REQ-07)
-- โค้ด: api/modules/bookings/repository.js บรรทัด 648  ฟังก์ชัน declareLateArrival()
-- ค้น: BR-63  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- -- อัปเดตการจอง
-- UPDATE Booking  -- ตาราง Booking
-- SET status = 'LATE_ARRIVAL', expected_arrival_at = @expected_arrival_at,  -- สถานะ LATE_ARRIVAL และเวลาที่จะมา
--     status_changed_at = CURRENT_TIMESTAMP  -- เวลาเปลี่ยนสถานะ
-- WHERE booking_id = @booking_id;  -- ตามรหัส
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT booking_code, status, expected_arrival_at FROM Booking WHERE status = 'LATE_ARRIVAL';

-- ----------------------------------------------------------------------
-- BR-65 หน้างานแม่บ้าน (REQ-10)
-- โค้ด: api/modules/room-operations/repository.js บรรทัด 27  ฟังก์ชัน cleaning()
-- ค้น: BR-65  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- INSERT INTO RoomEvent (room_id, booking_room_id, event_type, status, employee_id, related_event_id, started_at) VALUES (@room_id, @booking_room_id, 'CLEANING_STARTED', 'STARTED', @employee_id, @event_id, CURRENT_TIMESTAMP);
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT room_event_id, room_id, event_type, status, employee_id, related_event_id, started_at, completed_at FROM RoomEvent WHERE event_type LIKE 'CLEANING%' ORDER BY room_event_id DESC LIMIT 10;

-- ----------------------------------------------------------------------
-- BR-66 ฟอร์มแนบรูปของแม่บ้าน (REQ-10)
-- โค้ด: api/modules/room-operations/repository.js บรรทัด 47  ฟังก์ชัน reportDamage()
-- ค้น: BR-66  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- INSERT INTO RoomEvent (room_id, event_type, status, employee_id, item, description, photo_reference) VALUES (@room_id, 'DAMAGE_REPORTED', 'REPORTED', @employee_id, @item, @description, @photo_reference);
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT room_event_id, room_id, item, description, photo_reference, status, employee_id, created_at FROM RoomEvent WHERE event_type = 'DAMAGE_REPORTED' ORDER BY room_event_id DESC LIMIT 10;

-- ----------------------------------------------------------------------
-- BR-67 ปุ่มปิดห้องของบริหาร (REQ-10)
-- โค้ด: api/modules/room-operations/repository.js บรรทัด 80  ฟังก์ชัน closeRoom()
-- ค้น: BR-67  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- INSERT INTO RoomEvent (room_id, event_type, status, employee_id, reason, effective_from, effective_to) VALUES (@room_id, 'ROOM_CLOSED', 'ACTIVE', @employee_id, @reason, COALESCE(@effective_from, CURRENT_TIMESTAMP), @effective_to);
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT e.room_event_id, e.room_id, r.current_status, e.status, e.reason, e.effective_from, e.effective_to FROM RoomEvent e JOIN Room r ON r.room_id = e.room_id WHERE e.event_type = 'ROOM_CLOSED' ORDER BY e.room_event_id DESC LIMIT 5;

-- ----------------------------------------------------------------------
-- BR-68 ปุ่มเปิดห้องของบริหาร (REQ-10)
-- โค้ด: api/modules/room-operations/repository.js บรรทัด 96  ฟังก์ชัน reopen()
-- ค้น: BR-68  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- INSERT INTO RoomEvent (room_id, event_type, status, employee_id, related_event_id, reason, effective_from) VALUES (@room_id, 'ROOM_REOPENED', 'ACTIVE', @employee_id, @event_id, @reason, CURRENT_TIMESTAMP);
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT e.room_event_id, e.room_id, r.current_status, e.related_event_id, e.reason, e.effective_from FROM RoomEvent e JOIN Room r ON r.room_id = e.room_id WHERE e.event_type = 'ROOM_REOPENED' ORDER BY e.room_event_id DESC LIMIT 5;

-- ----------------------------------------------------------------------
-- BR-69 ประวัติรายห้อง (REQ-10)
-- โค้ด: api/modules/room-operations/repository.js บรรทัด 107  ฟังก์ชัน history()
-- ค้น: BR-69  (เปิดปุ่ม ab)
-- [SELECT รันได้]
SELECT room_event_id AS id, event_type AS eventType, status, employee_id AS employeeId,  -- ดึงเหตุการณ์: รหัส ประเภท สถานะ พนักงาน
related_event_id AS relatedEventId, item, description, photo_reference AS photoReference, reason,  -- เหตุการณ์ที่อ้างอิง ของ รายละเอียด รูป เหตุผล
started_at AS startedAt, completed_at AS completedAt, effective_from AS effectiveFrom,  -- เวลาเริ่ม เวลาเสร็จ ช่วงมีผล
effective_to AS effectiveTo, created_at AS createdAt FROM RoomEvent WHERE room_id = @room_id  -- และเวลาสร้าง ของห้องนี้
ORDER BY created_at DESC, room_event_id DESC LIMIT 20 OFFSET 0;

-- ----------------------------------------------------------------------
-- BR-70 ฟอร์มรีวิวหลัง Check-out (REQ-11)
-- โค้ด: api/modules/reviews/repository.js บรรทัด 20  ฟังก์ชัน create()
-- ค้น: BR-70  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- INSERT INTO Review (booking_id,rating,content,status) VALUES (@booking_id,@rating,@content,'PUBLISHED');
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT review_id, booking_id, rating, content, status, created_at FROM Review ORDER BY review_id DESC LIMIT 10;

-- ----------------------------------------------------------------------
-- BR-71 ระบบตรวจสิทธิ์รีวิว (REQ-11)
-- โค้ด: api/modules/reviews/repository.js บรรทัด 15  ฟังก์ชัน create()
-- ค้น: BR-71  (เปิดปุ่ม ab)
-- [SELECT รันได้]
SELECT booking_id AS id,status FROM Booking WHERE booking_id=@booking_id AND customer_id=@customer_id FOR UPDATE;

-- ----------------------------------------------------------------------
-- BR-72 ปุ่มซ่อนรีวิวของ Superadmin (REQ-11)
-- โค้ด: api/modules/reviews/repository.js บรรทัด 31  ฟังก์ชัน hide()
-- ค้น: BR-72  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- UPDATE Review SET status='HIDDEN',hidden_by=@employee_id,hidden_at=CURRENT_TIMESTAMP,hidden_reason=@reason WHERE review_id=@id;
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT review_id, booking_id, status, hidden_by, hidden_at, hidden_reason FROM Review WHERE status = 'HIDDEN';

-- ----------------------------------------------------------------------
-- BR-73 สถานที่ท่องเที่ยว (REQ-11)
-- โค้ด: api/modules/promotions/repository.js บรรทัด 44  ฟังก์ชัน listAttractions()
-- ค้น: BR-73  (เปิดปุ่ม ab)
-- [SELECT รันได้]
-- SQL ส่วนต้นของสถานที่/ทริป
SELECT service_id AS id, name, service_kind AS serviceKind, description,  -- รหัส ชื่อ ประเภท และรายละเอียด
       image_reference AS imageReference, season, visible, schedule_json AS schedule,  -- รูป ฤดูกาล การแสดงผล และตารางเวลา
       active, created_at AS createdAt, updated_at AS updatedAt  -- สถานะ เวลาสร้างและแก้ไข
FROM Service  -- ใช้ SQL ส่วนต้นของสถานที่
    WHERE service_kind = 'ATTRACTION' AND visible = TRUE AND active = TRUE ORDER BY id;

-- ----------------------------------------------------------------------
-- BR-74 หน้าต่างแชทในเว็บ (REQ-11)
-- โค้ด: api/modules/chat/repository.js บรรทัด 44  ฟังก์ชัน send()
-- ค้น: BR-74  (เปิดปุ่ม ab)
-- [คำสั่งแก้ข้อมูล] อย่ารัน (ค่า @... ระบบส่งมาตอนกดบนเว็บ) → โชว์โค้ด แล้วกดบนเว็บ
-- INSERT INTO ChatMessage (customer_id, sender_type, sender_employee_id, message_text) VALUES (@customer_id, @sender_type, @employee_id, @message);
-- ตรวจผลหลังกดบนเว็บ (รันได้):
SELECT message_id, customer_id, sender_type, sender_employee_id, message_text, sent_at FROM ChatMessage ORDER BY message_id DESC LIMIT 10;

-- ----------------------------------------------------------------------
-- BR-75 ดูข้อมูลผู้ใช้ (REQ-12): ยังไม่พบ query ใน repository.js
-- BR-32, BR-39, BR-64: ไม่มีในตาราง Requirement
