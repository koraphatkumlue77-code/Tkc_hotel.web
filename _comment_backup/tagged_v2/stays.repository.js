import { ApiError } from "../../middleware/errors.js";  // นำเข้าคลาส error ที่มีรหัส HTTP
import { writeAudit } from "../auth/repository.js";  // นำเข้าฟังก์ชันบันทึก AuditLog
import { centsToDecimal, decimalToCents } from "../bookings/money.js";  // นำเข้าตัวแปลงเงิน สตางค์ ↔ ทศนิยม

export class StaysRepository {  // คลาสจัดการการเข้าพัก: จัดห้อง เช็คอิน เช็คเอาต์ No-show และย้ายห้องฉุกเฉิน
  constructor(pool) {  // รับ connection pool
    this.pool = pool;  // เก็บ pool ไว้ใช้ยิง query
  }  // จบ constructor

  async listAvailableRooms(bookingId, bookingRoomId) {  // หาห้องจริงที่ว่างสำหรับจัดให้ห้องที่จองไว้
    const [bookingRows] = await this.pool.execute(`/* [REQ-07 / BR-28] */  -- อ่านการจองและห้องที่จอง
      SELECT b.status, DATE_FORMAT(b.check_in_date, '%Y-%m-%d') AS checkIn,  -- สถานะ และวันเช็คอิน
             DATE_FORMAT(b.check_out_date, '%Y-%m-%d') AS checkOut,  -- วันเช็คเอาต์
             br.room_type_id AS roomTypeId, br.guest_count AS guestCount  -- ประเภทห้อง และจำนวนแขก
      FROM Booking b  -- จากตาราง Booking
      JOIN BookingRoom br ON br.booking_id = b.booking_id  -- เชื่อมกับ BookingRoom
      WHERE b.booking_id = ? AND br.booking_room_id = ? LIMIT 1  -- ตามรหัสการจองและห้องที่จอง
    `, [bookingId, bookingRoomId]);  // ค่าที่แทน ?
    const bookingRoom = bookingRows[0];  // แถวข้อมูล
    if (!bookingRoom) throw new ApiError(404, "BOOKING_ROOM_NOT_FOUND", "Booked room was not found");  // ไม่พบ → 404
    if (!["CONFIRMED", "LATE_ARRIVAL"].includes(bookingRoom.status)) {  // จัดห้องได้เฉพาะการจองที่ยืนยันแล้วหรือแจ้งมาสาย
      throw new ApiError(409, "BOOKING_TRANSITION_INVALID", "Booking cannot be assigned in its current state");  // ไม่งั้นตอบ 409
    }  // จบเงื่อนไข

    const [rooms] = await this.pool.execute(`/* [REQ-07 / BR-28, BR-12] */  -- หาห้องที่ว่างจริง
      SELECT r.room_id AS id, r.room_code AS code, r.room_type_id AS roomTypeId,  -- รหัส เลขห้อง ประเภท
             r.area, rt.type_name AS roomTypeName  -- พื้นที่ และชื่อประเภท
      FROM Room r  -- จากตาราง Room
      JOIN RoomType rt ON rt.room_type_id = r.room_type_id  -- เชื่อมกับ RoomType
      WHERE r.current_status = 'AVAILABLE'  -- สถานะห้องต้องว่าง
        AND r.room_type_id = ? AND rt.capacity >= ?  -- ประเภทตรงกับที่จอง และพักได้พอ
        AND NOT EXISTS (  -- และไม่มี
          SELECT 1  -- (เลือกแถวใดก็ได้)
          FROM RoomAssignment ra  -- การจัดห้องอื่น
          JOIN BookingRoom other_br ON other_br.booking_room_id = ra.booking_room_id  -- ของห้องที่จองอื่น
          JOIN Booking other_booking ON other_booking.booking_id = other_br.booking_id  -- ของการจองอื่น
          WHERE ra.room_id = r.room_id  -- ที่ใช้ห้องนี้
            AND other_br.booking_room_id <> ?  -- ไม่ใช่ห้องที่จองนี้เอง
            AND ra.effective_from < ?  -- เริ่มก่อนวันออกของเรา
            AND COALESCE(ra.effective_to, '9999-12-31 23:59:59') > ?  -- และสิ้นสุดหลังวันเข้าของเรา (ช่วงทับกัน)
            AND other_booking.status IN ('CONFIRMED', 'CHECKED_IN', 'LATE_ARRIVAL')  -- และการจองนั้นยังมีผล
        )  -- (ปิดวงเล็บ NOT EXISTS)
      ORDER BY r.room_code  -- เรียงตามเลขห้อง
    `, [bookingRoom.roomTypeId, bookingRoom.guestCount, bookingRoomId, bookingRoom.checkOut, bookingRoom.checkIn]);  // ค่าที่แทน ?
    return rooms.map((room) => ({ ...room, id: Number(room.id), roomTypeId: Number(room.roomTypeId) }));  // แปลงรหัสเป็น number แล้วส่งกลับ
  }  // จบ method listAvailableRooms

  async assign(bookingId, input, principal) {  // จัดห้องจริงให้ห้องที่จอง (หรือเปลี่ยนห้องก่อนเช็คอิน)
    return this.#transaction(async (connection) => {  // ทำงานใน transaction
      const booking = await lockBooking(connection, bookingId);  // ล็อกการจอง
      ensureAssignmentRole(booking, principal);  // ตรวจสิทธิ์ (การจองออนไลน์ Reception จัดได้เฉพาะวันเช็คอิน)
      if (!["CONFIRMED", "LATE_ARRIVAL"].includes(booking.status)) stateError("Booking cannot be assigned in its current state");  // จัดห้องได้เฉพาะยืนยันแล้วหรือแจ้งมาสาย
      const bookingRoom = await lockBookingRoom(connection, bookingId, input.bookingRoomId);  // ล็อกห้องที่จอง
      const room = await lockRoom(connection, input.roomId);  // ล็อกห้องจริงที่จะจัด
      await validateTargetRoom(connection, booking, bookingRoom, room);  // ตรวจว่าห้องเหมาะสมและไม่ชนการจองอื่น

      const previous = await activeAssignment(connection, input.bookingRoomId);  // หาการจัดห้องปัจจุบัน
      if (previous?.roomId === input.roomId) {  // ถ้าเป็นห้องเดิมอยู่แล้ว
        return assignmentResponse(previous, booking, room, true);  // ส่งผลเดิมกลับ (ไม่ทำซ้ำ)
      }  // จบเงื่อนไข
      if (previous) {  // ถ้ามีการจัดห้องเดิมอยู่
        await connection.execute(  // ปิดการจัดเดิม
          "/* [REQ-07 / BR-29] */ UPDATE RoomAssignment SET effective_to = effective_from WHERE assignment_id = ?",  // SQL ตั้งวันสิ้นสุด = วันเริ่ม (ทำให้ไม่มีผล)
          [previous.id]  // ค่าที่แทน ?
        );  // จบ query
      }  // จบเงื่อนไข
      const [result] = await connection.execute(`/* [REQ-07 / BR-28, BR-29, BR-11] */  -- สร้างการจัดห้องใหม่
        INSERT INTO RoomAssignment  -- ลงตาราง RoomAssignment
          (booking_room_id, room_id, assigned_by, effective_from, effective_to, reason)  -- คอลัมน์ที่บันทึก
        VALUES (?, ?, ?, ?, ?, ?)  -- ค่าทั้ง 6 ช่อง
      `, [input.bookingRoomId, input.roomId, principal.id, booking.checkIn, booking.checkOut, input.reason]);  // ค่า: ห้องที่จอง ห้องจริง ผู้จัด ช่วงวันเข้าพัก เหตุผล
      const response = {  // ข้อมูลผลลัพธ์
        assignmentId: Number(result.insertId),  // รหัสการจัดห้อง
        bookingId,  // รหัสการจอง
        bookingRoomId: input.bookingRoomId,  // ห้องที่จอง
        roomId: input.roomId,  // ห้องจริง
        roomCode: room.roomCode,  // เลขห้อง
        effectiveFrom: booking.checkIn,  // เริ่มมีผล
        effectiveTo: booking.checkOut,  // สิ้นสุด
        replayed: false  // ไม่ใช่การทำซ้ำ
      };  // จบ object
      await writeAudit(connection, {  // บันทึกประวัติ
        entityType: "RoomAssignment", entityId: response.assignmentId,  // ประเภทและรหัส
        action: previous ? "ROOM_REASSIGNED" : "ROOM_ASSIGNED",  // จัดใหม่ หรือ เปลี่ยนห้อง
        actor: employeeActor(principal),  // ผู้ทำ
        before: previous,  // การจัดเดิม
        after: response,  // การจัดใหม่
        reason: input.reason  // เหตุผล
      });  // จบ writeAudit
      return response;  // ส่งผลกลับ
    });  // จบ transaction
  }  // จบ method assign

  async checkIn(bookingId, principal) {  // เช็คอินแขก
    return this.#transaction(async (connection) => {  // ทำงานใน transaction
      const booking = await lockBooking(connection, bookingId);  // ล็อกการจอง
      if (!["CONFIRMED", "LATE_ARRIVAL"].includes(booking.status)) stateError("Booking cannot be checked in");  // เช็คอินได้เฉพาะยืนยันแล้วหรือแจ้งมาสาย
      const today = bangkokDate(new Date());  // วันนี้ตามเวลาไทย
      if (today < booking.checkIn || today >= booking.checkOut) {  // ถ้าวันนี้ไม่อยู่ในช่วงเข้าพัก
        throw new ApiError(409, "CHECK_IN_DATE_INVALID", "Check-in is outside the booked stay");  // ตอบ 409
      }  // จบเงื่อนไข
      const assignments = await lockActiveAssignments(connection, bookingId);  // ล็อกการจัดห้องที่มีผลทั้งหมดของการจองนี้
      if (assignments.length !== booking.roomCount) {  // ทุกห้องที่จองต้องถูกจัดห้องแล้ว
        throw new ApiError(409, "ROOM_ASSIGNMENT_INCOMPLETE", "Every booked room must be assigned before Check-in");  // ไม่งั้นตอบ 409
      }  // จบเงื่อนไข
      if (new Set(assignments.map(({ bookingRoomId }) => bookingRoomId)).size !== booking.roomCount) {  // แต่ละห้องที่จองต้องมีการจัดห้องเดียว
        throw new ApiError(409, "ROOM_ASSIGNMENT_INCOMPLETE", "Every booked room must have one assignment");  // ไม่งั้นตอบ 409
      }  // จบเงื่อนไข
      for (const assignment of assignments) {  // วนทุกห้องที่จัด
        if (assignment.roomStatus !== "AVAILABLE") {  // ห้องต้องว่าง
          throw new ApiError(409, "ROOM_ASSIGNMENT_CONFLICT", "An assigned room is not available");  // ไม่งั้นตอบ 409
        }  // จบเงื่อนไข
      }  // จบวนลูป
      const roomIds = assignments.map(({ roomId }) => roomId);  // รายการรหัสห้องจริง
      await updateRoomStatuses(connection, roomIds, "OCCUPIED", principal.id, "Guest checked in");  // เปลี่ยนห้องทั้งหมดเป็น OCCUPIED
      await connection.execute(`/* [REQ-07 / BR-13, BR-14] */  -- อัปเดตการจอง
        UPDATE Booking  -- ตาราง Booking
        SET status = 'CHECKED_IN', status_changed_at = CURRENT_TIMESTAMP,  -- สถานะ CHECKED_IN และเวลาเปลี่ยนสถานะ
            status_changed_by = ?, actual_check_in_at = CURRENT_TIMESTAMP,  -- ผู้เปลี่ยน และเวลาเช็คอินจริง
            checked_in_by = ?  -- พนักงานที่เช็คอิน
        WHERE booking_id = ?  -- ตามรหัสการจอง
      `, [principal.id, principal.id, bookingId]);  // ค่าที่แทน ?
      const response = { bookingId, bookingCode: booking.bookingCode, status: "CHECKED_IN", roomIds };  // ข้อมูลผลลัพธ์
      await writeAudit(connection, {  // บันทึกประวัติ
        entityType: "Booking", entityId: bookingId, action: "CHECKED_IN",  // ประเภท รหัส และการกระทำ
        actor: employeeActor(principal), before: bookingState(booking), after: response  // ผู้ทำ ข้อมูลก่อนและหลัง
      });  // จบ writeAudit
      return response;  // ส่งผลกลับ
    });  // จบ transaction
  }  // จบ method checkIn

  async noShow(bookingId, input, principal) {  // บันทึกว่าแขกไม่มาเข้าพัก (No-show)
    return this.#transaction(async (connection) => {  // ทำงานใน transaction
      const booking = await lockBooking(connection, bookingId);  // ล็อกการจอง
      if (!["CONFIRMED", "LATE_ARRIVAL"].includes(booking.status)) stateError("Booking cannot be marked No-show");  // ทำได้เฉพาะยืนยันแล้วหรือแจ้งมาสาย
      if (bangkokDate(new Date()) < booking.checkIn) {  // ถ้ายังไม่ถึงวันเช็คอิน
        throw new ApiError(409, "NO_SHOW_TOO_EARLY", "No-show cannot be recorded before arrival day");  // ตอบ 409 ยังเร็วเกินไป
      }  // จบเงื่อนไข
      if (booking.status === "LATE_ARRIVAL" && booking.expectedArrivalAt  // ถ้าแจ้งมาสายและมีเวลาที่จะมา
          && new Date(booking.expectedArrivalAt).valueOf() > Date.now()) {  // และยังไม่ถึงเวลานั้น
        throw new ApiError(409, "NO_SHOW_TOO_EARLY", "The declared late-arrival time has not passed");  // ตอบ 409 ยังไม่ถึงเวลาที่แจ้ง
      }  // จบเงื่อนไข
      await connection.execute(`/* [REQ-07 / BR-62, REQ-06 / BR-57] */  -- ปิดการจัดห้องทั้งหมดของการจองนี้
        UPDATE RoomAssignment ra  -- ตาราง RoomAssignment
        JOIN BookingRoom br ON br.booking_room_id = ra.booking_room_id  -- เชื่อม BookingRoom
        SET ra.effective_to = CASE  -- ตั้งวันสิ้นสุด
          WHEN ra.effective_from > CURRENT_TIMESTAMP THEN ra.effective_from  -- ถ้ายังไม่เริ่มให้เท่ากับวันเริ่ม
          ELSE CURRENT_TIMESTAMP END  -- ไม่งั้นเป็นตอนนี้
        WHERE br.booking_id = ? AND ra.effective_to > ra.effective_from  -- ของการจองนี้ที่ยังมีผล
      `, [bookingId]);  // ค่าที่แทน ?
      await connection.execute(`/* [REQ-07 / BR-62, REQ-06 / BR-57] */  -- อัปเดตการจอง
        UPDATE Booking SET status = 'NO_SHOW', status_changed_at = CURRENT_TIMESTAMP,  -- สถานะ NO_SHOW และเวลาเปลี่ยน
          status_changed_by = ? WHERE booking_id = ?  -- ผู้เปลี่ยน ตามรหัสการจอง
      `, [principal.id, bookingId]);  // ค่าที่แทน ?
      const response = { bookingId, bookingCode: booking.bookingCode, status: "NO_SHOW" };  // ข้อมูลผลลัพธ์
      await writeAudit(connection, {  // บันทึกประวัติ
        entityType: "Booking", entityId: bookingId, action: "NO_SHOW_RECORDED",  // ประเภท รหัส และการกระทำ
        actor: employeeActor(principal), before: bookingState(booking), after: response,  // ผู้ทำ ข้อมูลก่อนและหลัง
        reason: input.reason  // เหตุผล
      });  // จบ writeAudit
      return response;  // ส่งผลกลับ
    });  // จบ transaction
  }  // จบ method noShow

  async requestEmergencyMove(bookingId, input, principal) {  // ขอย้ายห้องฉุกเฉิน (ต้องรออนุมัติ)
    return this.#transaction(async (connection) => {  // ทำงานใน transaction
      const booking = await lockBooking(connection, bookingId);  // ล็อกการจอง
      if (booking.status !== "CHECKED_IN") stateError("Emergency moves require a checked-in booking");  // ต้องเป็นแขกที่เช็คอินแล้ว
      const bookingRoom = await lockBookingRoom(connection, bookingId, input.bookingRoomId);  // ล็อกห้องที่จอง
      const current = await activeAssignment(connection, input.bookingRoomId);  // หาห้องที่พักอยู่ตอนนี้
      if (!current) throw new ApiError(409, "ROOM_ASSIGNMENT_INCOMPLETE", "The occupied room assignment was not found");  // ไม่พบ → 409
      if (current.roomId === input.roomId) {  // ถ้าห้องปลายทางเป็นห้องเดิม
        throw new ApiError(409, "ROOM_ASSIGNMENT_CONFLICT", "The target room is already assigned");  // ตอบ 409
      }  // จบเงื่อนไข
      const room = await lockRoom(connection, input.roomId);  // ล็อกห้องปลายทาง
      await validateTargetRoom(connection, booking, bookingRoom, room);  // ตรวจว่าห้องปลายทางเหมาะสม
      const [result] = await connection.execute(`/* [REQ-07 / BR-30] */  -- สร้างคำขอย้ายห้อง
        INSERT INTO RoomAssignment  -- ลงตาราง RoomAssignment
          (booking_room_id, room_id, assigned_by, effective_from, effective_to, reason)  -- คอลัมน์ที่บันทึก
        VALUES (?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?)  -- วันเริ่ม = วันสิ้นสุด (ยังไม่มีผลจนกว่าจะอนุมัติ)
      `, [input.bookingRoomId, input.roomId, principal.id, input.reason]);  // ค่าที่แทน ?
      const response = {  // ข้อมูลผลลัพธ์
        assignmentId: Number(result.insertId), bookingId,  // รหัสคำขอ และการจอง
        bookingRoomId: input.bookingRoomId, fromRoomId: current.roomId,  // ห้องที่จอง และห้องเดิม
        requestedRoomId: input.roomId, requestedRoomCode: room.roomCode,  // ห้องปลายทาง
        status: "PENDING_APPROVAL"  // สถานะรออนุมัติ
      };  // จบ object
      await writeAudit(connection, {  // บันทึกประวัติ (ใช้แสดงสถานะคำขอด้วย)
        entityType: "RoomAssignment", entityId: response.assignmentId,  // ประเภทและรหัส
        action: "EMERGENCY_MOVE_REQUESTED", actor: employeeActor(principal),  // การกระทำ และผู้ขอ
        before: current, after: response, reason: input.reason  // ห้องเดิม คำขอ และเหตุผล
      });  // จบ writeAudit
      return response;  // ส่งผลกลับ
    });  // จบ transaction
  }  // จบ method requestEmergencyMove

  async decideEmergencyMove(assignmentId, decision, input, principal) {  // อนุมัติหรือปฏิเสธการย้ายห้องฉุกเฉิน
    return this.#transaction(async (connection) => {  // ทำงานใน transaction
      const [rows] = await connection.execute(`/* [REQ-07 / BR-30] */  -- อ่านคำขอย้ายห้อง
        SELECT ra.assignment_id AS id, ra.booking_room_id AS bookingRoomId,  -- รหัส และห้องที่จอง
               ra.room_id AS roomId, ra.reason,  -- ห้องปลายทาง และเหตุผล
               br.booking_id AS bookingId, br.room_type_id AS roomTypeId,  -- การจอง และประเภทห้อง
               b.status AS bookingStatus, DATE_FORMAT(b.check_out_date, '%Y-%m-%d') AS checkOut  -- สถานะการจอง และวันเช็คเอาต์
        FROM RoomAssignment ra  -- จาก RoomAssignment
        JOIN BookingRoom br ON br.booking_room_id = ra.booking_room_id  -- เชื่อม BookingRoom
        JOIN Booking b ON b.booking_id = br.booking_id  -- เชื่อม Booking
        WHERE ra.assignment_id = ? FOR UPDATE  -- ตามรหัสคำขอ และล็อก
      `, [assignmentId]);  // ค่าที่แทน ?
      const request = rows[0];  // แถวคำขอ
      if (!request) throw new ApiError(404, "EMERGENCY_MOVE_NOT_FOUND", "Emergency move was not found");  // ไม่พบ → 404
      const [audits] = await connection.execute(`/* [REQ-07 / BR-30] */  -- อ่านประวัติของคำขอนี้
        SELECT action FROM AuditLog  -- การกระทำจาก AuditLog
        WHERE entity_type = 'RoomAssignment' AND entity_id = ?  -- ของคำขอนี้
          AND action IN ('EMERGENCY_MOVE_REQUESTED', 'EMERGENCY_MOVE_APPROVED', 'EMERGENCY_MOVE_REJECTED')  -- เฉพาะการขอ อนุมัติ และปฏิเสธ
        ORDER BY audit_log_id FOR UPDATE  -- เรียงและล็อก
      `, [assignmentId]);  // ค่าที่แทน ?
      if (!audits.some(({ action }) => action === "EMERGENCY_MOVE_REQUESTED")) {  // ถ้าไม่เคยมีการขอ (ไม่ใช่คำขอย้ายห้อง)
        throw new ApiError(404, "EMERGENCY_MOVE_NOT_FOUND", "Emergency move was not found");  // ตอบ 404
      }  // จบเงื่อนไข
      if (audits.some(({ action }) => action !== "EMERGENCY_MOVE_REQUESTED")) {  // ถ้ามีการตัดสินไปแล้ว
        throw new ApiError(409, "EMERGENCY_MOVE_DECIDED", "Emergency move was already decided");  // ตอบ 409
      }  // จบเงื่อนไข
      if (request.bookingStatus !== "CHECKED_IN") stateError("Emergency move booking is no longer checked in");  // แขกต้องยังเช็คอินอยู่
      if (decision === "REJECTED") {  // ถ้าปฏิเสธ
        const response = { assignmentId, bookingId: Number(request.bookingId), status: "REJECTED" };  // ข้อมูลผลลัพธ์
        await writeAudit(connection, {  // บันทึกประวัติการปฏิเสธ
          entityType: "RoomAssignment", entityId: assignmentId,  // ประเภทและรหัส
          action: "EMERGENCY_MOVE_REJECTED", actor: employeeActor(principal),  // การกระทำ และผู้ตัดสิน
          after: response, reason: input.reason  // ผลลัพธ์ และเหตุผล
        });  // จบ writeAudit
        return response;  // ส่งผลกลับ
      }  // จบกรณีปฏิเสธ

      const current = await activeAssignment(connection, Number(request.bookingRoomId));  // กรณีอนุมัติ: หาห้องที่พักอยู่ตอนนี้
      if (!current || current.id === assignmentId) {  // ถ้าไม่พบ หรือเป็นคำขอนี้เอง
        throw new ApiError(409, "ROOM_ASSIGNMENT_INCOMPLETE", "Current occupied room was not found");  // ตอบ 409
      }  // จบเงื่อนไข
      const booking = await lockBooking(connection, Number(request.bookingId));  // ล็อกการจอง
      const bookingRoom = await lockBookingRoom(connection, Number(request.bookingId), Number(request.bookingRoomId));  // ล็อกห้องที่จอง
      const target = await lockRoom(connection, Number(request.roomId));  // ล็อกห้องปลายทาง
      await validateTargetRoom(connection, booking, bookingRoom, target, assignmentId);  // ตรวจห้องปลายทาง (ไม่นับคำขอนี้ตอนตรวจชน)
      await connection.execute(  // ปิดการจัดห้องเดิม
        "/* [REQ-07 / BR-30] */ UPDATE RoomAssignment SET effective_to = CURRENT_TIMESTAMP WHERE assignment_id = ?",  // SQL ตั้งวันสิ้นสุดเป็นตอนนี้
        [current.id]  // ค่าที่แทน ?
      );  // จบ query
      await connection.execute(`/* [REQ-07 / BR-30] */  -- เปิดใช้คำขอย้ายห้อง
        UPDATE RoomAssignment SET approved_by = ?, effective_from = CURRENT_TIMESTAMP,  -- ผู้อนุมัติ และเริ่มมีผลตอนนี้
          effective_to = ?, reason = ? WHERE assignment_id = ?  -- สิ้นสุดวันเช็คเอาต์ และเหตุผล
      `, [principal.id, request.checkOut, request.reason, assignmentId]);  // ค่าที่แทน ?
      await updateRoomStatuses(connection, [current.roomId], "NEEDS_CLEANING", principal.id, "Emergency room move");  // ห้องเดิมเปลี่ยนเป็นรอทำความสะอาด
      await updateRoomStatuses(connection, [Number(request.roomId)], "OCCUPIED", principal.id, "Emergency room move approved");  // ห้องใหม่เปลี่ยนเป็นมีแขกพัก
      await queueCleaning(connection, current.roomId, Number(request.bookingRoomId), principal.id, "Emergency room move");  // เพิ่มห้องเดิมเข้าคิวทำความสะอาด
      const response = {  // ข้อมูลผลลัพธ์
        assignmentId, bookingId: Number(request.bookingId), status: "APPROVED",  // คำขอ การจอง และสถานะอนุมัติ
        fromRoomId: current.roomId, roomId: Number(request.roomId), roomCode: target.roomCode  // ห้องเดิม ห้องใหม่ และเลขห้อง
      };  // จบ object
      await writeAudit(connection, {  // บันทึกประวัติการอนุมัติ
        entityType: "RoomAssignment", entityId: assignmentId,  // ประเภทและรหัส
        action: "EMERGENCY_MOVE_APPROVED", actor: employeeActor(principal),  // การกระทำ และผู้อนุมัติ
        before: current, after: response, reason: input.reason  // ห้องเดิม ผลลัพธ์ และเหตุผล
      });  // จบ writeAudit
      return response;  // ส่งผลกลับ
    });  // จบ transaction
  }  // จบ method decideEmergencyMove

  async checkOut(bookingId, principal) {  // เช็คเอาต์แขก
    return this.#transaction(async (connection) => {  // ทำงานใน transaction
      const booking = await lockBooking(connection, bookingId);  // ล็อกการจอง
      if (booking.status !== "CHECKED_IN") stateError("Only a checked-in booking can check out");  // ต้องเป็นแขกที่เช็คอินแล้ว
      const [[payment]] = await connection.execute(`/* [REQ-05 / BR-35, REQ-08 / BR-40] */  -- รวมยอดเงินที่จ่ายแล้วของการจองนี้
        SELECT COALESCE(SUM(CASE  -- รวมแบบมีเงื่อนไข
          WHEN direction = 'IN' AND status IN ('VERIFIED', 'APPROVED', 'COMPLETED') THEN amount  -- เงินเข้าที่ตรวจแล้ว บวก
          WHEN direction = 'OUT' AND status IN ('VERIFIED', 'APPROVED', 'COMPLETED') THEN -amount  -- เงินออก (คืนเงิน) ลบ
          ELSE 0 END), 0) AS paid  -- อย่างอื่นเป็น 0
        FROM Payment WHERE booking_id = ? FOR UPDATE  -- ตามรหัสการจอง และล็อก
      `, [bookingId]);  // ค่าที่แทน ?
      const totalCents = decimalToCents(booking.total);  // ยอดรวมการจอง (สตางค์)
      const paidCents = decimalToCents(String(payment.paid));  // ยอดที่จ่ายแล้ว (สตางค์)
      const outstandingCents = Math.max(0, totalCents - paidCents);  // ยอดค้างชำระ (ไม่ต่ำกว่า 0)
      if (outstandingCents > 0) {  // ถ้ายังค้างชำระ
        throw new ApiError(409, "BOOKING_BALANCE_DUE", "Booking balance must be paid before Check-out", {  // ตอบ 409 ต้องจ่ายให้ครบก่อนเช็คเอาต์
          outstanding: centsToDecimal(outstandingCents)  // พร้อมบอกยอดค้าง
        });  // จบ ApiError
      }  // จบเงื่อนไข
      const assignments = await lockActiveAssignments(connection, bookingId);  // ล็อกการจัดห้องที่มีผล
      if (assignments.length !== booking.roomCount) {  // ต้องครบทุกห้อง
        throw new ApiError(409, "ROOM_ASSIGNMENT_INCOMPLETE", "Active occupied rooms were not found");  // ไม่งั้นตอบ 409
      }  // จบเงื่อนไข
      for (const assignment of assignments) {  // วนทุกห้อง
        await connection.execute(  // ปิดการจัดห้อง
          "/* [REQ-02 / BR-11] */ UPDATE RoomAssignment SET effective_to = CURRENT_TIMESTAMP WHERE assignment_id = ?",  // SQL ตั้งวันสิ้นสุดเป็นตอนนี้
          [assignment.id]  // ค่าที่แทน ?
        );  // จบ query
        await queueCleaning(connection, assignment.roomId, assignment.bookingRoomId, principal.id, "Guest checked out");  // เพิ่มห้องเข้าคิวทำความสะอาด
      }  // จบวนลูป
      await updateRoomStatuses(  // เปลี่ยนสถานะห้อง
        connection, assignments.map(({ roomId }) => roomId),  // ทุกห้องของการจองนี้
        "NEEDS_CLEANING", principal.id, "Guest checked out"  // เป็นรอทำความสะอาด
      );  // จบการเรียก
      await connection.execute(`/* [REQ-07 / BR-14] */  -- อัปเดตการจอง
        UPDATE Booking SET status = 'CHECKED_OUT', status_changed_at = CURRENT_TIMESTAMP,  -- สถานะ CHECKED_OUT และเวลาเปลี่ยน
          status_changed_by = ?, actual_check_out_at = CURRENT_TIMESTAMP,  -- ผู้เปลี่ยน และเวลาเช็คเอาต์จริง
          checked_out_by = ? WHERE booking_id = ?  -- พนักงานที่เช็คเอาต์ ตามรหัสการจอง
      `, [principal.id, principal.id, bookingId]);  // ค่าที่แทน ?
      const response = {  // ข้อมูลผลลัพธ์
        bookingId, bookingCode: booking.bookingCode, status: "CHECKED_OUT",  // การจอง รหัสจอง และสถานะ
        outstanding: "0.00", roomIds: assignments.map(({ roomId }) => roomId)  // ไม่มียอดค้าง และรายการห้อง
      };  // จบ object
      await writeAudit(connection, {  // บันทึกประวัติ
        entityType: "Booking", entityId: bookingId, action: "CHECKED_OUT",  // ประเภท รหัส และการกระทำ
        actor: employeeActor(principal), before: bookingState(booking), after: response  // ผู้ทำ ข้อมูลก่อนและหลัง
      });  // จบ writeAudit
      return response;  // ส่งผลกลับ
    });  // จบ transaction
  }  // จบ method checkOut

  async #transaction(work) {  // ตัวช่วย transaction
    const connection = await this.pool.getConnection();  // ขอ connection จาก pool
    try {  // เริ่มส่วนที่อาจเกิด error
      await connection.beginTransaction();  // เริ่ม transaction
      const result = await work(connection);  // รันงาน
      await connection.commit();  // ยืนยัน
      return result;  // ส่งผลกลับ
    } catch (error) {  // ถ้าเกิด error
      await connection.rollback();  // ยกเลิก transaction
      throw error;  // ส่ง error ต่อ
    } finally {  // ทำเสมอ
      connection.release();  // คืน connection
    }
  }  // จบ #transaction
}  // จบคลาส StaysRepository

async function lockBooking(connection, bookingId) {  // อ่านการจองพร้อมล็อก
  const [rows] = await connection.execute(`/* [REQ-07 / BR-13, BR-14] */  -- ยิง query
    SELECT b.booking_id AS id, b.booking_code AS bookingCode, b.status, b.channel,  -- รหัส รหัสจอง สถานะ และช่องทาง (ONLINE/WALK_IN)
           DATE_FORMAT(b.check_in_date, '%Y-%m-%d') AS checkIn,  -- วันเช็คอิน
           DATE_FORMAT(b.check_out_date, '%Y-%m-%d') AS checkOut,  -- วันเช็คเอาต์
           b.expected_arrival_at AS expectedArrivalAt,  -- เวลาที่แจ้งว่าจะมา (กรณีมาสาย)
           CAST(b.total_snapshot AS CHAR) AS total,  -- ยอดรวม
           (SELECT COUNT(*) FROM BookingRoom br WHERE br.booking_id = b.booking_id) AS roomCount  -- จำนวนห้องในการจอง
    FROM Booking b WHERE b.booking_id = ? FOR UPDATE  -- ตามรหัส และล็อก
  `, [bookingId]);  // ค่าที่แทน ?
  if (!rows[0]) throw new ApiError(404, "BOOKING_NOT_FOUND", "Booking was not found");  // ไม่พบ → 404
  return { ...rows[0], id: Number(rows[0].id), roomCount: Number(rows[0].roomCount) };  // แปลงรหัสและจำนวนห้องเป็น number
}  // จบ lockBooking

async function lockBookingRoom(connection, bookingId, bookingRoomId) {  // อ่านห้องที่จองพร้อมล็อก
  const [rows] = await connection.execute(`/* [REQ-01 / BR-7] */  -- ยิง query
    SELECT booking_room_id AS id, room_type_id AS roomTypeId, guest_count AS guestCount  -- รหัส ประเภท และจำนวนแขก
    FROM BookingRoom WHERE booking_room_id = ? AND booking_id = ? FOR UPDATE  -- ตามรหัสห้องที่จองและการจอง และล็อก
  `, [bookingRoomId, bookingId]);  // ค่าที่แทน ?
  if (!rows[0]) throw new ApiError(404, "BOOKING_ROOM_NOT_FOUND", "Booked room was not found");  // ไม่พบ → 404
  return { id: Number(rows[0].id), roomTypeId: Number(rows[0].roomTypeId), guestCount: Number(rows[0].guestCount) };  // แปลงเป็น number แล้วส่งกลับ
}  // จบ lockBookingRoom

async function lockRoom(connection, roomId) {  // อ่านห้องจริงพร้อมล็อก
  const [rows] = await connection.execute(`/* [REQ-01 / BR-4, BR-7] */  -- ยิง query
    SELECT r.room_id AS id, r.room_type_id AS roomTypeId, r.room_code AS roomCode,  -- รหัส ประเภท และเลขห้อง
           r.current_status AS status, rt.capacity  -- สถานะ และความจุ
    FROM Room r JOIN RoomType rt ON rt.room_type_id = r.room_type_id  -- จาก Room เชื่อม RoomType
    WHERE r.room_id = ? FOR UPDATE  -- ตามรหัสห้อง และล็อก
  `, [roomId]);  // ค่าที่แทน ?
  if (!rows[0]) throw new ApiError(404, "ROOM_NOT_FOUND", "Room was not found");  // ไม่พบ → 404
  return {  // ส่งข้อมูลห้องกลับ
    id: Number(rows[0].id), roomTypeId: Number(rows[0].roomTypeId),  // รหัสและประเภท
    roomCode: rows[0].roomCode, status: rows[0].status, capacity: Number(rows[0].capacity)  // เลขห้อง สถานะ และความจุ
  };  // จบ object
}  // จบ lockRoom

async function validateTargetRoom(connection, booking, bookingRoom, room, ignoredAssignmentId = 0) {  // ตรวจว่าห้องปลายทางใช้ได้กับห้องที่จอง
  if (room.roomTypeId !== bookingRoom.roomTypeId || bookingRoom.guestCount > room.capacity) {  // ประเภทต้องตรงและพักได้พอ
    throw new ApiError(400, "ROOM_ASSIGNMENT_INVALID", "Room type or capacity does not match the booking");  // ไม่งั้นตอบ 400
  }  // จบเงื่อนไข
  if (room.status !== "AVAILABLE") {  // ห้องต้องว่าง
    throw new ApiError(409, "ROOM_ASSIGNMENT_CONFLICT", "Target room is not available");  // ไม่งั้นตอบ 409
  }  // จบเงื่อนไข
  const [[overlap]] = await connection.execute(`/* [REQ-01 / BR-12] */  -- นับการจัดห้องอื่นที่ช่วงเวลาทับกัน
    SELECT COUNT(*) AS count  -- นับจำนวน
    FROM RoomAssignment ra  -- จาก RoomAssignment
    JOIN BookingRoom br ON br.booking_room_id = ra.booking_room_id  -- เชื่อม BookingRoom
    JOIN Booking b ON b.booking_id = br.booking_id  -- เชื่อม Booking
    WHERE ra.room_id = ? AND ra.assignment_id <> ?  -- ห้องนี้ ไม่นับคำขอที่ยกเว้น
      AND ra.booking_room_id <> ?  -- ไม่นับห้องที่จองนี้เอง
      AND ra.effective_from < ? AND ra.effective_to > ?  -- ช่วงเวลาทับกับการเข้าพัก
      AND b.status IN ('CONFIRMED', 'LATE_ARRIVAL', 'CHECKED_IN')  -- การจองนั้นยังมีผล
  `, [room.id, ignoredAssignmentId, bookingRoom.id, booking.checkOut, booking.checkIn]);  // ค่าที่แทน ?
  if (Number(overlap.count) > 0) {  // ถ้าทับกัน
    throw new ApiError(409, "ROOM_ASSIGNMENT_CONFLICT", "Room is assigned to an overlapping stay");  // ตอบ 409
  }  // จบเงื่อนไข
}  // จบ validateTargetRoom

async function activeAssignment(connection, bookingRoomId) {  // หาการจัดห้องที่มีผลล่าสุดของห้องที่จอง
  const [rows] = await connection.execute(`/* [REQ-07 / BR-14] */  -- ยิง query
    SELECT ra.assignment_id AS id, ra.booking_room_id AS bookingRoomId,  -- รหัสการจัด และห้องที่จอง
           ra.room_id AS roomId, r.room_code AS roomCode,  -- ห้องจริง และเลขห้อง
           ra.effective_from AS effectiveFrom, ra.effective_to AS effectiveTo  -- ช่วงเวลามีผล
    FROM RoomAssignment ra JOIN Room r ON r.room_id = ra.room_id  -- จาก RoomAssignment เชื่อม Room
    WHERE ra.booking_room_id = ? AND ra.effective_to > ra.effective_from  -- ของห้องที่จองนี้ที่ยังมีผล
    ORDER BY ra.assignment_id DESC LIMIT 1 FOR UPDATE  -- เอาล่าสุด 1 แถว และล็อก
  `, [bookingRoomId]);  // ค่าที่แทน ?
  if (!rows[0]) return null;  // ไม่พบส่ง null
  return {  // ส่งข้อมูลกลับ
    ...rows[0], id: Number(rows[0].id), bookingRoomId: Number(rows[0].bookingRoomId),  // แปลงรหัสเป็น number
    roomId: Number(rows[0].roomId)  // รหัสห้อง
  };  // จบ object
}  // จบ activeAssignment

async function lockActiveAssignments(connection, bookingId) {  // ล็อกการจัดห้องที่มีผลของทุกห้องในการจอง
  const [rows] = await connection.execute(`/* [REQ-07 / BR-13] */  -- ยิง query
    SELECT ra.assignment_id AS id, ra.booking_room_id AS bookingRoomId,  -- รหัสการจัด และห้องที่จอง
           ra.room_id AS roomId, r.current_status AS roomStatus  -- ห้องจริง และสถานะห้อง
    FROM BookingRoom br  -- จาก BookingRoom
    JOIN RoomAssignment ra ON ra.assignment_id = (  -- เชื่อมกับการจัดห้องล่าสุด
      SELECT MAX(candidate.assignment_id) FROM RoomAssignment candidate  -- ของห้องที่จองนี้
      WHERE candidate.booking_room_id = br.booking_room_id  -- (เงื่อนไขห้องที่จอง)
        AND candidate.effective_to > candidate.effective_from  -- ที่ยังมีผล
    )  -- (ปิดวงเล็บ)
    JOIN Room r ON r.room_id = ra.room_id  -- เชื่อม Room เพื่อดูสถานะ
    WHERE br.booking_id = ? ORDER BY br.booking_room_id FOR UPDATE  -- ของการจองนี้ เรียงและล็อก
  `, [bookingId]);  // ค่าที่แทน ?
  return rows.map((row) => ({  // แปลงแต่ละแถว
    id: Number(row.id), bookingRoomId: Number(row.bookingRoomId),  // รหัสการจัด และห้องที่จอง
    roomId: Number(row.roomId), roomStatus: row.roomStatus  // ห้องจริง และสถานะห้อง
  }));  // จบการแปลง
}  // จบ lockActiveAssignments

async function updateRoomStatuses(connection, roomIds, status, employeeId, reason) {  // เปลี่ยนสถานะห้องหลายห้อง
  for (const roomId of roomIds) {  // วนทีละห้อง
    await connection.execute(`/* [REQ-01 / BR-4, BR-22] */  -- อัปเดตห้อง
      UPDATE Room SET current_status = ?, status_changed_at = CURRENT_TIMESTAMP,  -- สถานะใหม่ และเวลาเปลี่ยน
        status_changed_by = ?, status_reason = ?, status_version = status_version + 1  -- ผู้เปลี่ยน เหตุผล และเพิ่มเวอร์ชัน
      WHERE room_id = ?  -- ตามรหัสห้อง
    `, [status, employeeId, reason, roomId]);  // ค่าที่แทน ?
  }  // จบวนลูป
}  // จบ updateRoomStatuses

async function queueCleaning(connection, roomId, bookingRoomId, employeeId, reason) {  // เพิ่มห้องเข้าคิวทำความสะอาด
  await connection.execute(`/* [REQ-10 / BR-5, BR-65] */  -- ยิง query
    INSERT INTO RoomEvent  -- ลงตาราง RoomEvent
      (room_id, booking_room_id, event_type, status, employee_id, reason)  -- คอลัมน์ที่บันทึก
    VALUES (?, ?, 'CLEANING_QUEUED', 'QUEUED', ?, ?)  -- ประเภท CLEANING_QUEUED สถานะ QUEUED
  `, [roomId, bookingRoomId, employeeId, reason]);  // ค่าที่แทน ?
}  // จบ queueCleaning

function ensureAssignmentRole(booking, principal) {  // ตรวจสิทธิ์จัดห้อง
  if (booking.channel === "ONLINE" && principal.role !== "superadmin"  // ถ้าจองออนไลน์ และไม่ใช่ superadmin
      && (principal.role !== "reception" || bangkokDate(new Date()) !== booking.checkIn)) {  // และ (ไม่ใช่ reception หรือไม่ใช่วันเช็คอิน)
    throw new ApiError(403, "ROLE_FORBIDDEN", "Reception can assign an online booking only on its check-in date");  // ตอบ 403
  }  // จบเงื่อนไข
}  // จบ ensureAssignmentRole

function stateError(message) {  // ตัวย่อโยน error สถานะการจองไม่ถูกต้อง
  throw new ApiError(409, "BOOKING_TRANSITION_INVALID", message);  // ตอบ 409 พร้อมข้อความ
}  // จบ stateError

function employeeActor(principal) {  // สร้างข้อมูลผู้ทำแบบพนักงาน (ใช้ใน Audit)
  return { type: "employee", id: principal.id };  // ชนิด employee และรหัส
}  // จบ employeeActor

function bookingState(booking) {  // ข้อมูลการจองแบบย่อ (ใช้ใน Audit)
  return { id: booking.id, bookingCode: booking.bookingCode, status: booking.status };  // รหัส รหัสจอง และสถานะ
}  // จบ bookingState

function assignmentResponse(assignment, booking, room, replayed) {  // สร้างผลลัพธ์จากการจัดห้องเดิม
  return {  // ส่ง object กลับ
    assignmentId: assignment.id, bookingId: booking.id,  // รหัสการจัด และการจอง
    bookingRoomId: assignment.bookingRoomId, roomId: assignment.roomId,  // ห้องที่จอง และห้องจริง
    roomCode: room.roomCode, effectiveFrom: assignment.effectiveFrom,  // เลขห้อง และเริ่มมีผล
    effectiveTo: assignment.effectiveTo, replayed  // สิ้นสุด และเป็นการทำซ้ำหรือไม่
  };  // จบ object
}  // จบ assignmentResponse

function bangkokDate(value) {  // แปลงเวลาเป็นวันที่ตามเวลาไทย (YYYY-MM-DD)
  return new Intl.DateTimeFormat("en-CA", {  // สร้างตัวจัดรูปแบบ
    timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit"  // เวลาไทย ปี/เดือน/วัน เป็นตัวเลข
  }).format(value);  // จัดรูปแบบค่าที่ส่งมา
}  // จบ bangkokDate
