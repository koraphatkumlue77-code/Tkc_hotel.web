export class DashboardRepository {  // คลาสดึงตัวเลขสรุปสำหรับหน้า Dashboard ของผู้บริหาร
  constructor(pool) { this.pool = pool; }  // รับ connection pool ของ MySQL แล้วเก็บไว้ใช้ยิง query

  async summary() {  // สรุปข้อมูลทั้งหมดของวันนี้ (ห้อง, เช็คอิน, กิจกรรม, รายได้เดือนนี้)
    const today = new Intl.DateTimeFormat("en-CA", {  // สร้างตัวจัดรูปแบบวันที่ (en-CA ให้ผลเป็น YYYY-MM-DD)
      timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit"  // ใช้เวลาประเทศไทย และกำหนดให้ปี/เดือน/วันเป็นตัวเลข
    }).format(new Date());  // จัดรูปแบบเวลาปัจจุบัน → ได้วันที่วันนี้ เช่น 2026-11-22
    const monthStart = `${today.slice(0, 7)}-01`;  // วันแรกของเดือนนี้ (ตัดเอา YYYY-MM แล้วต่อ -01) ใช้คิดรายได้รายเดือน
    const [roomRows, bookingRows, serviceRows, serviceBreakdownRows, tourRows, tourBreakdownRows, revenueRows] = await Promise.all([  // ยิง 7 query พร้อมกันด้วย Promise.all แล้วแยกผลใส่ตัวแปรตามลำดับ
      this.pool.execute(`/* [REQ-12 / BR-4, BR-67] */  -- Query 1: ข้อมูลห้องทั้งหมด
        SELECT COUNT(*) AS totalRooms,  -- นับจำนวนห้องทั้งหมด
               COALESCE(SUM(current_status = 'OUT_OF_SERVICE'), 0) AS outOfServiceRooms  -- นับห้องที่ปิดซ่อม (สถานะ OUT_OF_SERVICE) ถ้าไม่มีให้เป็น 0
        FROM Room  -- จากตาราง Room
      `),  // จบ query 1
      this.pool.execute(`/* [REQ-12 / BR-6, BR-13, BR-37] */  -- Query 2: ห้องที่ถูกจอง/มีคนพักในวันนี้
        SELECT COUNT(*) AS occupiedOrReservedRooms,  -- นับจำนวนห้องที่มีการจองครอบคลุมวันนี้
               COALESCE(SUM(b.check_in_date = ? AND b.status = 'CHECKED_IN'), 0) AS checkedInToday,  -- นับห้องที่เช็คอินแล้วในวันนี้
               COALESCE(SUM(b.check_in_date = ? AND b.status IN ('CONFIRMED', 'LATE_ARRIVAL')), 0) AS arrivalsDueToday  -- นับห้องที่ต้องมาเช็คอินวันนี้แต่ยังไม่มา (ยืนยันแล้วหรือแจ้งมาสาย)
        FROM BookingRoom br  -- จากตาราง BookingRoom (ห้องในแต่ละการจอง)
        JOIN Booking b ON b.booking_id = br.booking_id  -- เชื่อมกับ Booking เพื่อดูวันที่และสถานะการจอง
        WHERE b.check_in_date <= ? AND b.check_out_date > ?  -- เงื่อนไข: วันเข้าพักไม่เกินวันนี้ และวันออกหลังวันนี้ (ยังพักอยู่)
          AND (b.status IN ('PAYMENT_REVIEW', 'CONFIRMED', 'LATE_ARRIVAL', 'CHECKED_IN')  -- นับเฉพาะการจองที่สถานะยังมีผล
            OR (b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > CURRENT_TIMESTAMP))  -- หรือรอชำระเงินที่ยังไม่หมดเวลาถือห้อง
      `, [today, today, today, today]),  // จบ query 2 แล้วส่ง today แทน ? ทั้ง 4 ตัว
      this.pool.execute(`/* [REQ-08 / BR-17, BR-42] */  -- Query 3: จำนวนบริการที่มีการใช้งานวันนี้
        SELECT COUNT(DISTINCT bs.booking_service_id) AS servicesToday  -- นับการจองบริการ (ไม่นับซ้ำ)
        FROM ServiceUsage su  -- จากตาราง ServiceUsage (วันที่ใช้บริการ)
        JOIN BookingService bs ON bs.booking_service_id = su.booking_service_id  -- เชื่อมกับ BookingService (การจองบริการ)
        WHERE su.usage_date = ? AND su.status = 'ACTIVE'  -- เฉพาะวันนี้ และสถานะยังใช้งานอยู่
      `, [today]),  // จบ query 3 ส่ง today เข้าไป
      this.pool.execute(`/* [REQ-08 / BR-17, BR-42] */  -- Query 4: แยกจำนวนการจองตามชื่อบริการของวันนี้
        SELECT s.name, COUNT(DISTINCT bs.booking_service_id) AS bookingCount  -- ชื่อบริการ และจำนวนการจองของบริการนั้น
        FROM ServiceUsage su  -- จากตาราง ServiceUsage
        JOIN BookingService bs ON bs.booking_service_id = su.booking_service_id  -- เชื่อมกับ BookingService
        JOIN Service s ON s.service_id = bs.service_id  -- เชื่อมกับ Service เพื่อเอาชื่อบริการ
        WHERE su.usage_date = ? AND su.status = 'ACTIVE'  -- เฉพาะวันนี้และยังใช้งานอยู่
        GROUP BY s.service_id, s.name  -- จัดกลุ่มตามบริการ
        ORDER BY s.name  -- เรียงตามชื่อบริการ
      `, [today]),  // จบ query 4
      this.pool.execute(`/* [REQ-09 / BR-46] */  -- Query 5: จำนวนการจองทัวร์ของวันนี้
        SELECT COUNT(*) AS toursToday  -- นับจำนวนการจองทัวร์
        FROM TourReservation tr  -- จากตาราง TourReservation (การจองทัวร์)
        JOIN TourRound round_data ON round_data.tour_round_id = tr.tour_round_id  -- เชื่อมกับ TourRound (รอบทัวร์) เพื่อดูวันที่ทัวร์
        WHERE round_data.tour_date = ? AND tr.status <> 'CANCELLED'  -- เฉพาะรอบวันนี้ และไม่นับที่ยกเลิก
      `, [today]),  // จบ query 5
      this.pool.execute(`/* [REQ-09 / BR-46] */  -- Query 6: แยกจำนวนการจองทัวร์ตามชื่อทัวร์
        SELECT s.name, COUNT(*) AS bookingCount  -- ชื่อทัวร์ และจำนวนการจอง
        FROM TourReservation tr  -- จากตาราง TourReservation
        JOIN TourRound round_data ON round_data.tour_round_id = tr.tour_round_id  -- เชื่อมกับ TourRound
        JOIN Service s ON s.service_id = round_data.service_id  -- เชื่อมกับ Service เพื่อเอาชื่อทัวร์
        WHERE round_data.tour_date = ? AND tr.status <> 'CANCELLED'  -- เฉพาะวันนี้ และไม่นับที่ยกเลิก
        GROUP BY s.service_id, s.name  -- จัดกลุ่มตามทัวร์
        ORDER BY s.name  -- เรียงตามชื่อ
      `, [today]),  // จบ query 6
      this.pool.execute(`/* [REQ-05 / BR-15, BR-61] */  -- Query 7: รายได้สุทธิของเดือนนี้
        SELECT CAST(COALESCE(SUM(CASE  -- รวมยอดเงินแบบมีเงื่อนไข
          WHEN direction = 'IN' THEN amount  -- เงินเข้า (IN) บวกเข้า
          WHEN direction = 'OUT' AND transaction_type = 'REFUND_PAYOUT' THEN -amount  -- เงินคืนลูกค้า (OUT แบบ REFUND_PAYOUT) ลบออก
          ELSE 0 END), 0) AS CHAR) AS revenue  -- อย่างอื่นนับเป็น 0 แล้วแปลงผลรวมเป็นข้อความ (กันทศนิยมเพี้ยน)
        FROM Payment  -- จากตาราง Payment
        WHERE ((direction = 'IN' AND status IN ('VERIFIED', 'APPROVED', 'COMPLETED'))  -- เงินเข้าที่ตรวจสอบ/อนุมัติ/สำเร็จแล้ว
          OR (direction = 'OUT' AND transaction_type = 'REFUND_PAYOUT' AND status = 'COMPLETED'))  -- หรือเงินคืนที่จ่ายสำเร็จแล้ว
          AND CASE WHEN direction = 'IN' THEN COALESCE(verified_at, processed_at, submitted_at)  -- วันที่ของเงินเข้าใช้ verified_at ก่อน ถ้าไม่มีใช้ processed_at หรือ submitted_at
                   ELSE processed_at END >= ?  -- ส่วนเงินออกใช้ processed_at และต้องไม่ก่อนวันแรกของเดือน
          AND CASE WHEN direction = 'IN' THEN COALESCE(verified_at, processed_at, submitted_at)  -- ใช้วันที่แบบเดียวกันอีกครั้ง
                   ELSE processed_at END < DATE_ADD(?, INTERVAL 1 DAY)  -- และต้องก่อนวันพรุ่งนี้ (รวมทั้งวันนี้)
      `, [monthStart, today])  // จบ query 7 ส่งวันแรกของเดือนและวันนี้เข้าไป
    ]);  // จบ Promise.all
    const rooms = roomRows[0][0];  // แถวผลลัพธ์ของ query ห้อง
    const bookings = bookingRows[0][0];  // แถวผลลัพธ์ของ query การจอง
    const totalRooms = Number(rooms.totalRooms);  // จำนวนห้องทั้งหมดเป็น number
    const operationalRooms = Math.max(0, totalRooms - Number(rooms.outOfServiceRooms));  // ห้องที่ใช้งานได้ = ห้องทั้งหมด − ห้องปิดซ่อม (ไม่ต่ำกว่า 0)
    const servicesToday = Number(serviceRows[0][0].servicesToday);  // จำนวนบริการวันนี้
    const toursToday = Number(tourRows[0][0].toursToday);  // จำนวนทัวร์วันนี้
    return {  // ส่งผลสรุปกลับไปให้หน้า Dashboard
      occupancyPercent: operationalRooms  // อัตราการเข้าพัก (%): ถ้ามีห้องใช้งานได้
        ? Math.min(100, Math.round(Number(bookings.occupiedOrReservedRooms) * 100 / operationalRooms))  // = ห้องที่ถูกจอง × 100 ÷ ห้องที่ใช้งานได้ ปัดเศษ ไม่เกิน 100
        : 0,  // ถ้าไม่มีห้องใช้งานได้ให้เป็น 0
      checkedInRooms: Number(bookings.checkedInToday),  // จำนวนห้องที่เช็คอินวันนี้
      arrivalsDueRooms: Number(bookings.arrivalsDueToday),  // จำนวนห้องที่รอเช็คอินวันนี้
      activitiesToday: servicesToday + toursToday,  // กิจกรรมทั้งหมดวันนี้ = บริการ + ทัวร์
      servicesToday,  // จำนวนบริการวันนี้
      toursToday,  // จำนวนทัวร์วันนี้
      serviceBreakdown: serviceBreakdownRows[0].map((row) => ({ name: row.name, bookingCount: Number(row.bookingCount) })),  // รายการบริการพร้อมจำนวนการจอง (ใช้ทำกราฟ)
      tourBreakdown: tourBreakdownRows[0].map((row) => ({ name: row.name, bookingCount: Number(row.bookingCount) })),  // รายการทัวร์พร้อมจำนวนการจอง (ใช้ทำกราฟ)
      monthlyNetRevenue: revenueRows[0][0].revenue,  // รายได้สุทธิเดือนนี้
      totalRooms,  // จำนวนห้องทั้งหมด
      outOfServiceRooms: Number(rooms.outOfServiceRooms),  // จำนวนห้องที่ปิดซ่อม
      asOfDate: today  // วันที่ของข้อมูลชุดนี้
    };  // จบ object ผลลัพธ์
  }  // จบ method summary
}  // จบคลาส DashboardRepository
