/**
 * โครงสร้างไฟล์: api/modules/dashboard/repository.js
 * หน้าที่: ติดต่อฐานข้อมูลของโมดูล ข้อมูลแดชบอร์ด
 * ลำดับการทำงาน: รับคำสั่งจาก service → ทำ SQL/transaction → คืนข้อมูลจากฐานข้อมูล
 */

// ╔════════════════════════════════════════════════════════════════════╗
// ║             คำอธิบายโมดูล Dashboard Repository (ภาษาไทย)            ║
// ╚════════════════════════════════════════════════════════════════════╝
//
// ── ภาพรวม ──────────────────────────────────────────────────────────
// โมดูลนี้ดึงข้อมูลสรุปภาพรวมของโรงแรม (Dashboard KPI) สำหรับหน้า Dashboard
// ใช้ Promise.all ยิง 7 query พร้อมกัน เพื่อให้ได้ข้อมูลเร็วที่สุด
// ใช้ timezone Asia/Bangkok ในการคำนวณ "วันนี้"
//
// ── ตารางที่เกี่ยวข้อง ──────────────────────────────────────────────
// Room          — นับจำนวนห้องทั้งหมด, ห้องว่าง, ห้องไม่พร้อม
// Booking       — นับ booking ตามสถานะ (CHECKED_IN, CONFIRMED ฯลฯ)
// BookingService — นับกิจกรรม/บริการวันนี้
// Service       — ชื่อบริการ + ชนิด (FITNESS, SAUNA, TOUR ฯลฯ)
// TourRound     — นับทัวร์วันนี้
// Payment       — คำนวณรายได้เดือนนี้
//
// ── Method: summary() ───────────────────────────────────────────────
// ดึง KPI ทั้งหมดในครั้งเดียว คืนเป็น object:
//
// ขั้นตอน:
//   1. คำนวณวันที่ "วันนี้" ด้วย timezone Bangkok
//      (ใช้ Intl.DateTimeFormat แปลง UTC → Asia/Bangkok)
//   2. ยิง 7 query พร้อมกัน (Promise.all):
//
//      [0] roomCounts — นับห้องแยกตาม status (AVAILABLE, OCCUPIED, 
//          NEEDS_CLEANING, OUT_OF_SERVICE) ด้วย GROUP BY room_status
//
//      [1] bookingCounts — นับ booking แยกตาม status
//          เฉพาะ booking ที่มี check_in_date = วันนี้
//          (ใช้ GROUP BY booking_status)
//
//      [2] servicesToday — COUNT บริการ (BookingService) ที่ service_date = วันนี้
//          ไม่นับ CANCELLED, ไม่นับ TOUR/ATTRACTION
//
//      [3] serviceBreakdown — เหมือน [2] แต่ GROUP BY service_kind
//          เพื่อแสดงจำนวนแยกตามชนิดบริการ (FITNESS: 5, SAUNA: 3 ฯลฯ)
//
//      [4] toursToday — COUNT ทัวร์วันนี้ (TourRound ที่มี round_date = วันนี้)
//
//      [5] tourBreakdown — เหมือน [4] แต่ GROUP BY service name
//          แสดงชื่อทัวร์แต่ละตัว (City Tour: 2, Temple Tour: 1 ฯลฯ)
//
//      [6] monthlyRevenue — รายได้เดือนนี้
//          = SUM(Payment ที่เป็น IN + verified) − SUM(Payment ที่เป็น OUT + completed)
//          IN = รับเงิน (ชำระค่าห้อง/บริการ), OUT = คืนเงิน (refund payout)
//
//   3. คำนวณ occupancyPercent:
//      = occupied / (total − outOfService) × 100
//      (ห้อง OUT_OF_SERVICE ไม่นับรวมในฐาน)
//
//   4. คืน object:
//      {
//        occupancyPercent, totalRooms, availableRooms, occupiedRooms,
//        outOfServiceRooms, needsCleaningRooms,
//        checkedIn, arrivalsToday (CONFIRMED), pendingPayment,
//        activitiesToday, activityBreakdown,
//        toursToday, tourBreakdown,
//        monthlyRevenue (หน่วย: สตางค์ → ส่งเป็น cents ไป frontend แปลง)
//      }
//
// ── Pattern ที่ใช้ ──────────────────────────────────────────────────
// - Promise.all: ยิงหลาย query พร้อมกัน ไม่ต้องรอทีละอัน
// - Bangkok Timezone: ใช้ Intl.DateTimeFormat ไม่ใช้ moment/dayjs
// - Revenue = SUM(IN) − SUM(OUT): เงินเข้า ลบ เงินคืน
// - Money in cents: ทุกจำนวนเงินเก็บเป็น "สตางค์" (integer) ป้องกันทศนิยมลอย
//
// ── FR/BR ที่เกี่ยวข้อง ─────────────────────────────────────────────
// FR: แสดงสรุปภาพรวมโรงแรมวันนี้ (Dashboard)
// BR: อัตราเข้าพัก = ห้องที่มีคนอยู่ ÷ (ห้องทั้งหมด − ห้องปิดซ่อม)
// BR: รายได้ = เงินเข้า − เงินคืน (เฉพาะเดือนนี้)
// Entity: Room, Booking, BookingService, Service, TourRound, Payment
//

// SQL รวม KPI จาก Room, Booking, BookingRoom, ServiceUsage, TourReservation และ Payment
export class DashboardRepository {
  constructor(pool) { this.pool = pool; }

  async summary() {
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit"
    }).format(new Date());
    const monthStart = `${today.slice(0, 7)}-01`;
    const [roomRows, bookingRows, serviceRows, serviceBreakdownRows, tourRows, tourBreakdownRows, revenueRows] = await Promise.all([
      this.pool.execute(`
        SELECT COUNT(*) AS totalRooms,
               COALESCE(SUM(current_status = 'OUT_OF_SERVICE'), 0) AS outOfServiceRooms
        FROM Room
      `),
      this.pool.execute(`
        SELECT COUNT(*) AS occupiedOrReservedRooms,
               COALESCE(SUM(b.check_in_date = ? AND b.status = 'CHECKED_IN'), 0) AS checkedInToday,
               COALESCE(SUM(b.check_in_date = ? AND b.status IN ('CONFIRMED', 'LATE_ARRIVAL')), 0) AS arrivalsDueToday
        FROM BookingRoom br
        JOIN Booking b ON b.booking_id = br.booking_id
        WHERE b.check_in_date <= ? AND b.check_out_date > ?
          AND (b.status IN ('PAYMENT_REVIEW', 'CONFIRMED', 'LATE_ARRIVAL', 'CHECKED_IN')
            OR (b.status = 'PENDING_PAYMENT' AND b.hold_expires_at > CURRENT_TIMESTAMP))
      `, [today, today, today, today]),
      this.pool.execute(`
        SELECT COUNT(DISTINCT bs.booking_service_id) AS servicesToday
        FROM ServiceUsage su
        JOIN BookingService bs ON bs.booking_service_id = su.booking_service_id
        WHERE su.usage_date = ? AND su.status = 'ACTIVE'
      `, [today]),
      this.pool.execute(`
        SELECT s.name, COUNT(DISTINCT bs.booking_service_id) AS bookingCount
        FROM ServiceUsage su
        JOIN BookingService bs ON bs.booking_service_id = su.booking_service_id
        JOIN Service s ON s.service_id = bs.service_id
        WHERE su.usage_date = ? AND su.status = 'ACTIVE'
        GROUP BY s.service_id, s.name
        ORDER BY s.name
      `, [today]),
      this.pool.execute(`
        SELECT COUNT(*) AS toursToday
        FROM TourReservation tr
        JOIN TourRound round_data ON round_data.tour_round_id = tr.tour_round_id
        WHERE round_data.tour_date = ? AND tr.status <> 'CANCELLED'
      `, [today]),
      this.pool.execute(`
        SELECT s.name, COUNT(*) AS bookingCount
        FROM TourReservation tr
        JOIN TourRound round_data ON round_data.tour_round_id = tr.tour_round_id
        JOIN Service s ON s.service_id = round_data.service_id
        WHERE round_data.tour_date = ? AND tr.status <> 'CANCELLED'
        GROUP BY s.service_id, s.name
        ORDER BY s.name
      `, [today]),
      this.pool.execute(`
        SELECT CAST(COALESCE(SUM(CASE
          WHEN direction = 'IN' THEN amount
          WHEN direction = 'OUT' AND transaction_type = 'REFUND_PAYOUT' THEN -amount
          ELSE 0 END), 0) AS CHAR) AS revenue
        FROM Payment
        WHERE ((direction = 'IN' AND status IN ('VERIFIED', 'APPROVED', 'COMPLETED'))
          OR (direction = 'OUT' AND transaction_type = 'REFUND_PAYOUT' AND status = 'COMPLETED'))
          AND CASE WHEN direction = 'IN' THEN COALESCE(verified_at, processed_at, submitted_at)
                   ELSE processed_at END >= ?
          AND CASE WHEN direction = 'IN' THEN COALESCE(verified_at, processed_at, submitted_at)
                   ELSE processed_at END < DATE_ADD(?, INTERVAL 1 DAY)
      `, [monthStart, today])
    ]);
    const rooms = roomRows[0][0];
    const bookings = bookingRows[0][0];
    const totalRooms = Number(rooms.totalRooms);
    const operationalRooms = Math.max(0, totalRooms - Number(rooms.outOfServiceRooms));
    const servicesToday = Number(serviceRows[0][0].servicesToday);
    const toursToday = Number(tourRows[0][0].toursToday);
    return {
      occupancyPercent: operationalRooms
        ? Math.min(100, Math.round(Number(bookings.occupiedOrReservedRooms) * 100 / operationalRooms))
        : 0,
      checkedInRooms: Number(bookings.checkedInToday),
      arrivalsDueRooms: Number(bookings.arrivalsDueToday),
      activitiesToday: servicesToday + toursToday,
      servicesToday,
      toursToday,
      serviceBreakdown: serviceBreakdownRows[0].map((row) => ({ name: row.name, bookingCount: Number(row.bookingCount) })),
      tourBreakdown: tourBreakdownRows[0].map((row) => ({ name: row.name, bookingCount: Number(row.bookingCount) })),
      monthlyNetRevenue: revenueRows[0][0].revenue,
      totalRooms,
      outOfServiceRooms: Number(rooms.outOfServiceRooms),
      asOfDate: today
    };
  }
}
