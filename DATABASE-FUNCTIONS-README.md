# TKC Hotel — คู่มือฟังก์ชันและฐานข้อมูล (Database Functions Reference)

> สำหรับ Demo Presentation — ใช้ trace: **FR → BR → Entity → Table/Column → Query**

---

## สารบัญ

1. [Auth — ล็อกอิน, สมัคร, Session](#1-auth--ล็อกอิน-สมัคร-session)
2. [Bookings — จองห้อง](#2-bookings--จองห้อง)
3. [Rooms — ข้อมูลห้อง, ประเภทห้อง](#3-rooms--ข้อมูลห้อง-ประเภทห้อง)
4. [Promotions — โปรโมชัน](#4-promotions--โปรโมชัน)
5. [Payments — ชำระเงิน, สลิป](#5-payments--ชำระเงิน-สลิป)
6. [Refunds — คืนเงิน](#6-refunds--คืนเงิน)
7. [Reviews — รีวิว](#7-reviews--รีวิว)
8. [Chat — แชท](#8-chat--แชท)
9. [Services — บริการเสริม](#9-services--บริการเสริม)
10. [Tours — ทริปท่องเที่ยว](#10-tours--ทริปท่องเที่ยว)
11. [Stays — เช็คอิน/เช็คเอาท์](#11-stays--เช็คอินเช็คเอาท์)
12. [Room Operations — สถานะห้อง, ทำความสะอาด](#12-room-operations--สถานะห้อง-ทำความสะอาด)
13. [Employees — บัญชีพนักงาน](#13-employees--บัญชีพนักงาน)
14. [Dashboard — KPI, สรุปข้อมูล](#14-dashboard--kpi-สรุปข้อมูล)
15. [Audit — บันทึกการกระทำ](#15-audit--บันทึกการกระทำ)
16. [ภาพรวมตาราง Database ทั้งหมด](#16-ภาพรวมตาราง-database-ทั้งหมด)
17. [Pattern สำคัญที่ใช้ทั้งระบบ](#17-pattern-สำคัญที่ใช้ทั้งระบบ)

---

## 1. Auth — ล็อกอิน, สมัคร, Session

**ไฟล์:** `api/modules/auth/repository.js`

### ตารางที่ใช้

| ตาราง | หน้าที่ |
|-------|---------|
| Customer | เก็บบัญชีลูกค้า (email, password_hash, ชื่อ, เบอร์โทร) |
| Employee | เก็บบัญชีพนักงาน (email, password_hash, ชื่อ, role) |
| AuditLog | บันทึกทุกการกระทำ (ใช้ทั้งระบบ) |

### ฟังก์ชัน

| ฟังก์ชัน | หน้าที่ | SQL หลัก | ตารางที่ใช้ |
|----------|---------|----------|------------|
| `createCustomer(data)` | สมัครสมาชิกลูกค้า | INSERT Customer → SELECT → writeAudit | Customer, AuditLog |
| `findCustomerByEmail(email)` | ค้นหาลูกค้าจาก email (ใช้ตอน login) | SELECT FROM Customer WHERE email=? | Customer |
| `findEmployeeByEmail(email)` | ค้นหาพนักงานจาก email (ใช้ตอน login) | SELECT FROM Employee WHERE email=? | Employee |
| `findCustomerById(id)` | ดึงข้อมูลลูกค้าจาก ID (ใช้ตรวจ session) | SELECT FROM Customer WHERE customer_id=? | Customer |
| `findEmployeeById(id)` | ดึงข้อมูลพนักงานจาก ID | SELECT FROM Employee WHERE employee_id=? | Employee |
| `updateCustomerProfile(id, data)` | แก้ไขโปรไฟล์ลูกค้า | UPDATE Customer SET ... → writeAudit | Customer, AuditLog |
| `updateCustomerPassword(id, hash)` | เปลี่ยนรหัสผ่านลูกค้า | UPDATE Customer SET password_hash=? → writeAudit | Customer, AuditLog |
| `recordLogin(type, id)` | บันทึกเวลา login ล่าสุด | UPDATE SET last_login_at=NOW() | Customer หรือ Employee |
| `writeAudit(...)` | ★ เขียน AuditLog (ใช้ทั้งระบบ) | INSERT INTO AuditLog | AuditLog |

### FR/BR

- **FR:** สมัครสมาชิก / ล็อกอิน / แก้โปรไฟล์ / เปลี่ยนรหัสผ่าน
- **BR:** email ต้องไม่ซ้ำ (UNIQUE constraint)
- **BR:** ทุกการเปลี่ยนแปลงต้องเขียน AuditLog

---

## 2. Bookings — จองห้อง

**ไฟล์:** `api/modules/bookings/repository.js` (1,006 บรรทัด — ไฟล์ใหญ่ที่สุด)

### ตารางที่ใช้

| ตาราง | หน้าที่ |
|-------|---------|
| Booking | การจองหลัก (สถานะ, วันที่, ยอดรวม, โปรโมชั่น) |
| BookingRoom | ห้องในการจอง (ประเภท, จำนวนคน, วันเข้า-ออก, ราคา snapshot) |
| BookingService | บริการเสริมในการจอง |
| PaymentHold | กำหนดเวลาชำระ (30 นาที) |
| Promotion | ตรวจสอบ+ใช้โปรโมชั่น |
| RoomType | ดึงข้อมูลประเภทห้อง |
| Customer | ดึงข้อมูลลูกค้า |

### สถานะ Booking (Status Flow)

```
PENDING_PAYMENT → PAYMENT_REVIEW → CONFIRMED → CHECKED_IN → CHECKED_OUT
                                  ↓                        
                              LATE_ARRIVAL                 
                                  ↓
                              CANCELLED / NO_SHOW
```

### ฟังก์ชัน

| ฟังก์ชัน | หน้าที่ | SQL หลัก | ตารางที่ใช้ |
|----------|---------|----------|------------|
| `create(data, principal)` | ★ สร้างการจอง | INSERT Booking → INSERT BookingRoom (ทีละห้อง) → INSERT PaymentHold → Audit | Booking, BookingRoom, PaymentHold, Promotion, RoomType, AuditLog |
| `listCustomer(customerId, page, limit)` | ลูกค้าดูรายการจองของตัวเอง | SELECT FROM Booking WHERE customer_id=? | Booking, BookingRoom, RoomType |
| `getCustomer(bookingId, customerId)` | ลูกค้าดูรายละเอียดจอง | SELECT + JOIN ทุกตาราง | Booking, BookingRoom, BookingService, RoomType, Service |
| `listStaff(filters, page, limit)` | พนักงานดูรายการจอง (กรองได้) | SELECT + dynamic WHERE | Booking, BookingRoom, Customer, RoomType |
| `getStaff(bookingId)` | พนักงานดูรายละเอียดจอง | SELECT + JOIN ทุกตาราง | Booking, BookingRoom, BookingService, Customer, RoomType |
| `cancel(bookingId, principal)` | ยกเลิกการจอง | UPDATE status→CANCELLED, ปิด PaymentHold → Audit | Booking, PaymentHold, AuditLog |
| `notifyLateArrival(bookingId, body, principal)` | แจ้งมาสาย | UPDATE status→LATE_ARRIVAL + expected_arrival_time → Audit | Booking, AuditLog |

### FR/BR

- **FR:** สร้าง/ดู/ยกเลิกการจอง / แจ้งมาสาย
- **BR:** สร้าง booking แล้วต้องจ่ายภายใน 30 นาที (PaymentHold)
- **BR:** ราคา "ถ่ายภาพ" ตอนจอง (rate_snapshot_cents) ไม่เปลี่ยนภายหลัง
- **BR:** โปรโมชั่นตรวจ: code ถูก + valid_from/until + is_active
- **BR:** ยกเลิกได้เฉพาะ PENDING_PAYMENT / PAYMENT_REVIEW / CONFIRMED

---

## 3. Rooms — ข้อมูลห้อง, ประเภทห้อง

**ไฟล์:** `api/modules/rooms/repository.js`

### ตารางที่ใช้

| ตาราง | หน้าที่ |
|-------|---------|
| Room | ห้องจริง (เลขห้อง, ชั้น, สถานะ, status_version) |
| RoomType | ประเภทห้อง (ชื่อ, ราคา, จำนวนคนสูงสุด) |
| RoomAssignment | จับคู่ห้อง-booking (ตรวจว่าห้องว่างไหม) |
| RoomEvent | เหตุการณ์ห้อง (ปิดซ่อม, ทำความสะอาด) |

### สถานะห้อง (Room Status Flow)

```
AVAILABLE → OCCUPIED → NEEDS_CLEANING → AVAILABLE
     ↕                      ↕
OUT_OF_SERVICE ←────────────┘
```

### ฟังก์ชัน

| ฟังก์ชัน | หน้าที่ | SQL หลัก | ตารางที่ใช้ |
|----------|---------|----------|------------|
| `listRoomTypes()` | ดึงประเภทห้องทั้งหมด + COUNT ห้อง | SELECT + GROUP BY room_type_id | RoomType, Room |
| `findAvailability({checkIn, checkOut, guests})` | ★ ค้นหาห้องว่าง | Complex LEFT JOIN + UNION subqueries | RoomType, Room, RoomAssignment, RoomEvent |
| `listStaffRooms(filters)` | พนักงานดูรายการห้อง | SELECT + dynamic WHERE | Room, RoomType, RoomAssignment |
| `summarizeStaffRooms()` | สรุปจำนวนห้องตามสถานะ | SELECT COUNT GROUP BY room_status | Room |
| `findStaffRoomById(roomId)` | ดูข้อมูลห้องเดียว | SELECT + JOIN assignment + booking | Room, RoomType, RoomAssignment, BookingRoom, Booking |
| `updateRoomStatus(roomId, {status, statusVersion})` | ★ เปลี่ยนสถานะห้อง | FOR UPDATE → ตรวจ version → UPDATE | Room, AuditLog |
| `createRoomType(data)` | สร้างประเภทห้องใหม่ | INSERT RoomType → Audit | RoomType, AuditLog |
| `updateRoomType(id, data)` | แก้ไขประเภทห้อง | FOR UPDATE → UPDATE → Audit | RoomType, AuditLog |
| `createRoom(data)` | สร้างห้องใหม่ | INSERT Room → Audit | Room, AuditLog |
| `updateRoomCatalog(roomId, data)` | แก้ไขห้อง | FOR UPDATE → ตรวจ conflict → UPDATE | Room, RoomAssignment, AuditLog |

### findAvailability — Query ที่ซับซ้อนที่สุด

```
availableRooms = totalRooms − reservedRooms − blockedRooms

reservedRooms = ห้องที่มี RoomAssignment ทับช่วงเวลา
blockedRooms  = closedRooms (ROOM_CLOSED ที่ไม่มี REOPENED)
              + cleaningRooms (CLEANING_QUEUED ที่ไม่มี COMPLETED)
```

### FR/BR

- **FR:** ค้นหาห้องว่าง / จัดการห้อง / เปลี่ยนสถานะ
- **BR:** Optimistic Concurrency — status_version ป้องกัน lost update
- **BR:** Role-based transition — สิทธิ์เปลี่ยนสถานะขึ้นกับ role (ใช้ policy.js)
- **BR:** ห้ามเปลี่ยนประเภทห้องขณะมีคนพัก (ตรวจ active assignment)

---

## 4. Promotions — โปรโมชัน

**ไฟล์:** `api/modules/promotions/repository.js`

### ตารางที่ใช้

| ตาราง | หน้าที่ |
|-------|---------|
| Promotion | โปรโมชั่นส่วนลด (code, discount%, วันที่, priority) |
| Service | บริการ (ใช้ service_kind='ATTRACTION' หรือ 'TOUR') |

### ฟังก์ชัน

| ฟังก์ชัน | หน้าที่ | SQL หลัก | ตารางที่ใช้ |
|----------|---------|----------|------------|
| `listPromotions()` | ดึงโปรโมชั่นทั้งหมด | SELECT ORDER BY priority DESC | Promotion |
| `savePromotion(data)` | สร้าง/อัปเดตโปรโมชั่น | INSERT หรือ UPDATE (ดูจาก data.id) | Promotion, AuditLog |
| `listAttractions()` | ดึงสถานที่ท่องเที่ยว/ทัวร์ (active) | SELECT WHERE service_kind IN ('ATTRACTION','TOUR') | Service |
| `listManageableAttractions()` | ดึงทั้งหมด (รวม inactive) สำหรับ staff | SELECT (ไม่กรอง is_active) | Service |
| `saveAttraction(data)` | สร้าง/อัปเดต attraction/tour | INSERT หรือ UPDATE | Service, AuditLog |

### FR/BR

- **FR:** จัดการโปรโมชั่น / จัดการสถานที่ท่องเที่ยว
- **BR:** code โปรโมชั่นต้องไม่ซ้ำ (UNIQUE)
- **BR:** ชื่อ attraction/tour ต้องไม่ซ้ำ
- **BR:** TOUR ใช้ charge_unit = PER_PERSON_PER_ROUND (แยกจาก ATTRACTION)

---

## 5. Payments — ชำระเงิน, สลิป

**ไฟล์:** `api/modules/payments/repository.js` (841 บรรทัด)

### ตารางที่ใช้

| ตาราง | หน้าที่ |
|-------|---------|
| Payment | ★ ตารางหลักการเงิน (ทั้ง payment + refund) |
| PaymentHold | กำหนดเวลาชำระ (30 นาที window) |
| Booking | ตรวจสถานะ + ยอดรวม |
| BookingRoom | ข้อมูลห้อง + ราคา snapshot |
| Room | สถานะห้อง (เปลี่ยนตอน settle) |
| RoomAssignment | ตรวจ assignment ตอน settle |
| RoomEvent | สร้าง CLEANING_QUEUED ตอน checkout |

### เงินเก็บเป็น cents (สตางค์)

```
⚠️ ทุกจำนวนเงินในระบบเก็บเป็น INTEGER (cents/สตางค์)
เช่น 1,500.00 บาท = 150000 cents
เหตุผล: ป้องกัน floating point error (0.1 + 0.2 ≠ 0.3)

Helpers: centsToDecimal(150000) → "1500.00"
         decimalToCents("1500.00") → 150000
         percentageOfCents(150000, 10) → 15000 (ส่วนลด 10%)
```

### Payment Types

| transaction_type | direction | ความหมาย |
|-----------------|-----------|----------|
| INITIAL_PAYMENT | IN | ชำระงวดแรก (ตอนจอง) |
| BALANCE | IN | ชำระส่วนที่เหลือ |
| FULL_PAYMENT | IN | ชำระเต็มจำนวน |
| WALK_IN_PAYMENT | IN | ชำระหน้างาน (walk-in) |
| REFUND_REQUEST | OUT | คำขอคืนเงิน |
| REFUND_PAYOUT | OUT | จ่ายเงินคืน |

### ฟังก์ชัน

| ฟังก์ชัน | หน้าที่ | SQL หลัก | ตารางที่ใช้ |
|----------|---------|----------|------------|
| `submitInitialProof(bookingId, body, principal)` | ★ ลูกค้าส่งหลักฐานชำระงวดแรก | ตรวจ idempotency → INSERT Payment(SUBMITTED) → UPDATE Booking→PAYMENT_REVIEW | Payment, Booking, PaymentHold, AuditLog |
| `resubmitProof(bookingId, body, principal)` | ส่งหลักฐานใหม่ (หลังถูก reject) | หา REJECTED payment → INSERT ใหม่ related | Payment, Booking, AuditLog |
| `listAccounting(filters)` | พนักงานดูรายการ payment | SELECT + dynamic WHERE + JOIN | Payment, Booking, Customer |
| `getAccounting(paymentId)` | ดูรายละเอียด payment | SELECT + JOIN | Payment, Booking, Customer, Employee |
| `getProofAccess(paymentId)` | ดึงรูปหลักฐาน | SELECT proof_image_ref | Payment |
| `decide(paymentId, {action, note}, principal)` | ★ อนุมัติ/ปฏิเสธหลักฐาน | VERIFY→Booking CONFIRMED / REJECT→Booking PENDING+สร้าง hold ใหม่ | Payment, Booking, PaymentHold, AuditLog |
| `recordReceipt(bookingId, body, principal)` | พนักงานบันทึกรับเงิน (เงินสด/walk-in) | คำนวณ outstanding → INSERT Payment(VERIFIED ทันที) | Payment, Booking, AuditLog |
| `previewSettlement(bookingId)` | แสดงตัวอย่าง settle | คำนวณ total, paid, outstanding | Booking, BookingRoom, Room, RoomAssignment, Payment |
| `settleStay(bookingId, {action}, principal)` | ★★ Settle check-in/check-out | CHECK_IN: จ่าย→ห้อง OCCUPIED / CHECK_OUT: จ่าย→ห้อง NEEDS_CLEANING | Payment, Booking, BookingRoom, Room, RoomAssignment, RoomEvent, AuditLog |
| `financialSummary({dateFrom, dateTo})` | สรุปรายได้ | GROUP BY method + type, SUM(IN) − SUM(OUT) | Payment |

### Outstanding Balance (ยอดค้างชำระ)

```
outstanding = booking.total_amount_cents
            − SUM(Payment ที่ IN + VERIFIED)
            + SUM(Payment ที่ OUT + COMPLETED)

ต้อง = 0 ก่อน checkout ได้
```

### FR/BR

- **FR:** ส่งหลักฐาน / อนุมัติ-ปฏิเสธ / บันทึกรับเงิน / Settle / สรุปรายได้
- **BR:** เงินเก็บเป็น cents (integer) ป้องกัน floating point
- **BR:** Idempotency key ป้องกันส่งซ้ำ
- **BR:** ต้องจ่ายภายใน PaymentHold window (30 นาที)
- **BR:** ปฏิเสธแล้วให้เวลาส่งใหม่ 30 นาที (สร้าง hold ใหม่)
- **BR:** Check-out ต้อง outstanding = 0
- **BR:** ราคา snapshot ตอนจอง ไม่เปลี่ยนตามราคาปัจจุบัน

---

## 6. Refunds — คืนเงิน

**ไฟล์:** `api/modules/refunds/repository.js`

### ตารางที่ใช้

| ตาราง | หน้าที่ |
|-------|---------|
| Payment | ★ ใช้ตาราง Payment เดียวกัน (ไม่มีตาราง Refund แยก!) |
| Booking | ดึงข้อมูลการจอง |
| Customer | ดึงชื่อลูกค้า |

### ⚠️ Refund = Payment Row

```
ไม่มีตาราง Refund แยก!
Refund ใช้ตาราง Payment แต่แยกด้วย:
  - transaction_type = 'REFUND_REQUEST' (คำขอ)
  - transaction_type = 'REFUND_PAYOUT'  (จ่ายจริง)
  - direction = 'OUT' (เงินออก)
```

### ฟังก์ชัน

| ฟังก์ชัน | หน้าที่ | SQL หลัก | ตารางที่ใช้ |
|----------|---------|----------|------------|
| `request(paymentId, {amountCents, reason}, principal)` | ขอคืนเงิน | ตรวจ source(IN+VERIFIED) → คำนวณ available → INSERT REFUND_REQUEST | Payment, AuditLog |
| `list(page, limit, status, bookingId)` | ดูรายการ refund | SELECT + JOIN | Payment, Booking, Customer |
| `decide(refundId, {action, reason}, principal)` | อนุมัติ/ปฏิเสธ | UPDATE status→APPROVED/REJECTED | Payment, AuditLog |
| `payout(refundId, {method, reference}, principal)` | จ่ายเงินคืน | ตรวจ idempotency → INSERT REFUND_PAYOUT → UPDATE request→COMPLETED | Payment, AuditLog |

### Available Amount (ยอดที่คืนได้)

```
availableCents = source.amount_cents 
               − SUM(PENDING + APPROVED REFUND_REQUESTs ที่ชี้กลับ source)

คืนเงินไม่เกินยอดที่จ่ายมา − ยอดที่ขอคืนไปแล้ว
```

### FR/BR

- **FR:** ขอคืนเงิน / อนุมัติ-ปฏิเสธ / จ่ายเงินคืน
- **BR:** คืนไม่เกินยอดที่จ่าย − ยอดที่ขอคืนแล้ว
- **BR:** ต้องอนุมัติก่อนจ่าย (PENDING → APPROVED → payout)
- **BR:** Idempotency key ป้องกันจ่ายซ้ำ

---

## 7. Reviews — รีวิว

**ไฟล์:** `api/modules/reviews/repository.js`

### ตารางที่ใช้

| ตาราง | หน้าที่ |
|-------|---------|
| Review | เก็บรีวิว (rating 1-5, comment, hidden) |
| Booking | ตรวจสถานะ CHECKED_OUT |
| BookingRoom | ดึงข้อมูลห้อง |
| Room / RoomType | ชื่อห้อง + ประเภท |
| Customer | ชื่อผู้เขียน |

### ฟังก์ชัน

| ฟังก์ชัน | หน้าที่ | SQL หลัก | ตารางที่ใช้ |
|----------|---------|----------|------------|
| `list(page, limit)` | ดูรีวิวที่ไม่ถูกซ่อน | SELECT WHERE hidden=0 + JOIN | Review, Booking, BookingRoom, Room, RoomType, Customer |
| `create(bookingId, {rating, comment}, principal)` | ★ เขียนรีวิว | Lock booking → ตรวจ CHECKED_OUT → ตรวจ duplicate → INSERT | Review, Booking, AuditLog |
| `hide(reviewId, {reason}, principal)` | ซ่อนรีวิว (soft) | Lock → UPDATE hidden=1 + reason | Review, AuditLog |

### FR/BR

- **FR:** เขียนรีวิวหลัง checkout / พนักงานซ่อนรีวิวไม่เหมาะสม
- **BR:** เขียนได้เฉพาะ CHECKED_OUT (ต้อง checkout แล้ว)
- **BR:** 1 รีวิวต่อ 1 booking (ป้องกัน duplicate)
- **BR:** ซ่อน = soft hide (ไม่ลบจริง เก็บหลักฐาน)

---

## 8. Chat — แชท

**ไฟล์:** `api/modules/chat/repository.js`

### ตารางที่ใช้

| ตาราง | หน้าที่ |
|-------|---------|
| ChatMessage | ข้อความแชท (sender, text, is_read, is_deleted) |
| Customer | ตรวจว่าลูกค้ามีตัวตน |
| Employee | ดึงชื่อพนักงานผู้ส่ง |

### ฟังก์ชัน

| ฟังก์ชัน | หน้าที่ | SQL หลัก | ตารางที่ใช้ |
|----------|---------|----------|------------|
| `messages(customerId, cursor, principal)` | ★ อ่านข้อความ + mark as read | TX: UPDATE is_read=1 → SELECT after cursor | ChatMessage, Employee |
| `send(customerId, text, principal)` | ส่งข้อความ | ตรวจ Customer → INSERT → Audit | ChatMessage, Customer, AuditLog |
| `deleteMessage(messageId, principal)` | ลบข้อความ (soft delete) | Lock → UPDATE is_deleted=1 + เปลี่ยน text→'[ข้อความถูกลบโดยเจ้าหน้าที่]' | ChatMessage, AuditLog |
| `conversations(principal)` | ดูรายการสนทนา (สำหรับ staff) | GROUP BY customer_id + COUNT unread + lastMessage | ChatMessage, Customer |

### FR/BR

- **FR:** ส่ง/อ่านข้อความ / ลบข้อความ / ดูรายการสนทนา
- **BR:** อ่านแล้ว mark as read อัตโนมัติ (ใน transaction เดียว)
- **BR:** ลบ = soft delete (แสดง '[ข้อความถูกลบโดยเจ้าหน้าที่]')
- **BR:** ทุกการส่ง/ลบ บันทึก AuditLog

---

## 9. Services — บริการเสริม

**ไฟล์:** `api/modules/services/repository.js`

### ตารางที่ใช้

| ตาราง | หน้าที่ |
|-------|---------|
| Service | บริการ (FITNESS, SAUNA, BREAKFAST, MINIBAR, LAUNDRY ฯลฯ) |
| BookingService | บริการที่ผูกกับ booking |
| FacilityPassUsage | การใช้บัตรผ่านสถานที่ (FITNESS/SAUNA) |
| Booking | ตรวจสถานะ + ปรับยอดรวม |
| BookingRoom | คำนวณช่วงวัน checkIn–checkOut |

### ฟังก์ชัน

| ฟังก์ชัน | หน้าที่ | SQL หลัก | ตารางที่ใช้ |
|----------|---------|----------|------------|
| `list()` | ดึงบริการ active (ไม่รวม TOUR/ATTRACTION) | SELECT WHERE is_active=1 AND service_kind NOT IN | Service |
| `listRounds(serviceId, date)` | ดูรอบ facility (FITNESS/SAUNA) | COUNT reserved → remaining = capacity − reserved | Service, BookingService |
| `addCustomer(bookingId, serviceId, body, principal)` | ★ ลูกค้าเพิ่มบริการ | lockOwnedBooking → createService | BookingService, Booking, Service, BookingRoom, FacilityPassUsage, AuditLog |
| `cancelCustomer(bookingServiceId, principal)` | ลูกค้ายกเลิกบริการ | Lock → ตรวจ owner → CANCELLED → ลดยอด booking | BookingService, Booking, AuditLog |
| `addStaff(bookingId, serviceId, body, principal)` | พนักงานเพิ่มบริการ | lockBooking → ตรวจ idempotency → createService | BookingService, Booking, Service, AuditLog |

### createService (Shared Logic)

```
1. Lock Service → ตรวจว่ามีอยู่จริง
2. ดึง BookingRoom → คำนวณ date range
3. ตรวจ service_date อยู่ใน range
4. คำนวณราคา:
   - BREAKFAST: breakfastDailyRate (จาก room rate snapshot)
   - อื่นๆ: quantity × base_rate_cents
5. ตรวจ duplicate (booking + service + date)
6. FITNESS/SAUNA → ตรวจ capacity + สร้าง FacilityPassUsage
7. INSERT BookingService
8. เพิ่มยอดรวม booking
```

### FR/BR

- **FR:** เพิ่ม/ยกเลิกบริการเสริม (ลูกค้าและพนักงาน)
- **BR:** ลูกค้าเพิ่มได้: CONFIRMED / CHECKED_IN / LATE_ARRIVAL
- **BR:** ลูกค้ายกเลิกได้: CONFIRMED / LATE_ARRIVAL (ก่อน check-in)
- **BR:** พนักงานเพิ่มได้: CHECKED_IN เท่านั้น
- **BR:** Facility services มี capacity limit ต่อรอบ
- **BR:** BREAKFAST ใช้ราคาจาก room rate snapshot

---

## 10. Tours — ทริปท่องเที่ยว

**ไฟล์:** `api/modules/tours/repository.js`

### ตารางที่ใช้

| ตาราง | หน้าที่ |
|-------|---------|
| TourRound | รอบทัวร์ (วันที่, เวลา, capacity, ไกด์) |
| Service | ข้อมูลทัวร์ (service_kind='TOUR') |
| BookingService | การจองทัวร์ (participant_code) |
| Booking | ตรวจสถานะ + ปรับยอดรวม |
| BookingRoom | คำนวณช่วงวัน |

### Progressive Pricing (ราคาเพิ่มตามจำนวนคน)

```
คนที่ 1: 1 × baseRate
คนที่ 2: 2 × baseRate
คนที่ 3: 3 × baseRate
...
sequence × baseRate = unitPrice
```

### ฟังก์ชัน

| ฟังก์ชัน | หน้าที่ | SQL หลัก | ตารางที่ใช้ |
|----------|---------|----------|------------|
| `listRounds(serviceId, date)` | ดูรอบทัวร์ + ที่นั่งเหลือ | SELECT + COUNT remaining | TourRound, BookingService |
| `ensureScheduledRounds(serviceId, dateFrom, dateTo)` | สร้างรอบอัตโนมัติจาก schedule | INSERT IGNORE TourRound | TourRound, Service |
| `saveRound(roundId, data, principal)` | สร้าง/แก้ไขรอบทัวร์ | INSERT หรือ UPDATE | TourRound, AuditLog |
| `add(bookingId, roundId, body, principal)` | ★ จองทัวร์ 1 คน | ตรวจ capacity → progressive price → INSERT | BookingService, TourRound, Booking, AuditLog |
| `addParty(bookingId, roundId, body, principal)` | ★ จองทัวร์ทั้งกลุ่ม | ตรวจ rate=0 → bulk INSERT + participant codes | BookingService, TourRound, Booking, AuditLog |
| `cancel(bookingServiceId, principal)` | ยกเลิกทัวร์ | Lock → CANCELLED → ลดยอด booking | BookingService, Booking, AuditLog |

### FR/BR

- **FR:** จองทัวร์เดี่ยว/กลุ่ม / ยกเลิก / จัดการรอบ
- **BR:** Progressive pricing (คนที่ n จ่าย n × baseRate)
- **BR:** Party booking ต้อง rate=0 (ฟรี)
- **BR:** ห้ามจองเกิน capacity
- **BR:** Participant code = 'WEB-' + UUID

---

## 11. Stays — เช็คอิน/เช็คเอาท์

**ไฟล์:** `api/modules/stays/repository.js`

### ตารางที่ใช้

| ตาราง | หน้าที่ |
|-------|---------|
| RoomAssignment | ★ จับคู่ห้องจริง ↔ BookingRoom |
| Booking | สถานะการจอง |
| BookingRoom | ห้องในการจอง |
| Room | ห้องจริง (เปลี่ยนสถานะ) |
| RoomType | ตรวจประเภท + capacity |
| RoomEvent | สร้าง CLEANING_QUEUED ตอน checkout |
| Payment | ตรวจยอดค้างก่อน checkout |

### ฟังก์ชัน

| ฟังก์ชัน | หน้าที่ | SQL หลัก | ตารางที่ใช้ |
|----------|---------|----------|------------|
| `listAvailableRooms(bookingRoomId)` | ค้นหาห้องว่างสำหรับ assign | SELECT WHERE AVAILABLE + ไม่ overlap | Room, RoomType, RoomAssignment, BookingRoom |
| `assign(bookingRoomId, roomId, principal)` | ★ Assign ห้องให้ booking | Lock → validate → ปิด assignment เก่า → INSERT ใหม่ | RoomAssignment, Room, BookingRoom, AuditLog |
| `checkIn(bookingId, principal)` | ★★ Check-in | ตรวจทุกห้อง assigned+AVAILABLE → ห้อง→OCCUPIED → Booking→CHECKED_IN | RoomAssignment, Room, Booking, BookingRoom, AuditLog |
| `noShow(bookingId, principal)` | Mark no-show | ตรวจ late arrival time → ปิด assignments → Booking→NO_SHOW | RoomAssignment, Booking, AuditLog |
| `requestEmergencyMove(bookingRoomId, targetRoomId, ...)` | ขอย้ายห้องฉุกเฉิน | INSERT pending assignment (from=to=today) | RoomAssignment, Room, BookingRoom, AuditLog |
| `decideEmergencyMove(assignmentId, action, principal)` | อนุมัติ/ปฏิเสธย้ายห้อง | APPROVE: ปิดเก่า→เปิดใหม่→queue cleaning / REJECT: ปิด pending | RoomAssignment, Room, RoomEvent, AuditLog |
| `checkOut(bookingId, principal)` | ★★ Check-out | ตรวจ outstanding=0 → ปิด assignments → queue cleaning → ห้อง→NEEDS_CLEANING → Booking→CHECKED_OUT | RoomAssignment, Room, Booking, RoomEvent, Payment, AuditLog |

### Check-in Flow

```
1. Lock Booking (FOR UPDATE) → ตรวจ CONFIRMED/LATE_ARRIVAL
2. Lock ทุก RoomAssignment
3. ตรวจ: ทุกห้อง assigned แล้ว + ทุกห้อง AVAILABLE
4. UPDATE ทุกห้อง → OCCUPIED
5. UPDATE Booking → CHECKED_IN
6. Audit
```

### Check-out Flow

```
1. Lock Booking → ตรวจ CHECKED_IN
2. ★ คำนวณ outstanding → ต้อง = 0
3. ปิด assignments ทั้งหมด (effective_to = today)
4. สร้าง CLEANING_QUEUED event ทุกห้อง
5. เปลี่ยนห้อง → NEEDS_CLEANING
6. UPDATE Booking → CHECKED_OUT
7. Audit
```

### FR/BR

- **FR:** Assign ห้อง / Check-in / Check-out / No-show / Emergency move
- **BR:** ทุกห้องต้อง assigned + AVAILABLE ก่อน check-in
- **BR:** ต้องจ่ายครบก่อน checkout (outstanding = 0)
- **BR:** Checkout แล้วห้องเข้าคิวทำความสะอาดอัตโนมัติ
- **BR:** No-show ต้องรอเลย late arrival time
- **BR:** Emergency move ต้องผ่านอนุมัติ

---

## 12. Room Operations — สถานะห้อง, ทำความสะอาด

**ไฟล์:** `api/modules/room-operations/repository.js`

### ตารางที่ใช้

| ตาราง | หน้าที่ |
|-------|---------|
| RoomEvent | ★ ทุกเหตุการณ์ของห้อง (เชื่อมกันผ่าน related_event_id) |
| Room | อัปเดตสถานะห้อง |
| Employee | ดึงชื่อผู้ทำ |

### RoomEvent Chain Pattern

```
ทำความสะอาด:
  CLEANING_QUEUED → CLEANING_STARTED → CLEANING_COMPLETED
  (แต่ละ event มี related_event_id ชี้กลับไปที่ event ก่อนหน้า)

ปิดห้อง:
  ROOM_CLOSED → ROOM_REOPENED

ความเสียหาย:
  DAMAGE_REPORTED → DAMAGE_REVIEWED → DAMAGE_RESOLVED
```

### ฟังก์ชัน

| ฟังก์ชัน | หน้าที่ | SQL หลัก | ตารางที่ใช้ |
|----------|---------|----------|------------|
| `listCleaning()` | ดูงานทำความสะอาดที่ยังไม่เสร็จ | CLEANING_QUEUED ที่ไม่มี COMPLETED | RoomEvent, Room, RoomType |
| `cleaning(eventId, action, principal)` | ★ START/COMPLETE cleaning | START: INSERT STARTED / COMPLETE: INSERT COMPLETED → ห้อง→AVAILABLE (หรือ OUT_OF_SERVICE ถ้ามี closure) | RoomEvent, Room, AuditLog |
| `reportDamage(roomId, {notes, photoReference}, principal)` | รายงานความเสียหาย | INSERT DAMAGE_REPORTED + photo | RoomEvent, Room, AuditLog |
| `photo(eventId)` | ดึงรูปความเสียหาย | SELECT photo_reference | RoomEvent |
| `listDamages(roomId)` | ดูรายงานความเสียหาย | SELECT DAMAGE_* events | RoomEvent |
| `damageDecision(eventId, action, body, principal)` | ตัดสินใจ damage | REVIEW: INSERT REVIEWED / RESOLVE: INSERT RESOLVED (ต้อง reviewed ก่อน) | RoomEvent, AuditLog |
| `closeRoom(roomId, {from, to, reason}, principal)` | ปิดห้อง | INSERT ROOM_CLOSED → ถ้า from≤วันนี้ → OUT_OF_SERVICE | RoomEvent, Room, AuditLog |
| `reopen(eventId, principal)` | เปิดห้อง | INSERT REOPENED → ตรวจ closure อื่น + cleaning → กำหนดสถานะใหม่ | RoomEvent, Room, AuditLog |
| `history(roomId, page, limit)` | ดูประวัติห้อง | SELECT ORDER BY DESC + pagination | RoomEvent, Employee |

### FR/BR

- **FR:** ทำความสะอาด / รายงานเสียหาย / ปิด-เปิดห้อง
- **BR:** Cleaning: QUEUED → STARTED → COMPLETED (ตามลำดับ)
- **BR:** Damage: ต้อง REVIEWED ก่อน RESOLVED
- **BR:** เปิดห้อง 1 closure แล้ว ถ้ามี closure อื่น ยังเป็น OUT_OF_SERVICE
- **BR:** Cleaning เสร็จ ถ้ามี closure ไม่กลับ AVAILABLE

---

## 13. Employees — บัญชีพนักงาน

**ไฟล์:** `api/modules/employees/repository.js`

### ตารางที่ใช้

| ตาราง | หน้าที่ |
|-------|---------|
| Employee | บัญชีพนักงาน (email, role, is_active) |

### 6 Role ในระบบ

| Role | ระดับ | หน้าที่ |
|------|-------|---------|
| SUPERADMIN | สูงสุด | จัดการทุกอย่าง |
| EXECUTIVE | MANAGEMENT | ผู้บริหาร |
| RECEPTION | STAFF | ต้อนรับ, check-in/out |
| ACCOUNTING | STAFF | บัญชี, การเงิน |
| HOUSEKEEPING | STAFF | ทำความสะอาด |
| CUSTOMER | - | ลูกค้า (ไม่ใช่ Employee) |

### ฟังก์ชัน

| ฟังก์ชัน | หน้าที่ | SQL หลัก | ตารางที่ใช้ |
|----------|---------|----------|------------|
| `list(page, limit)` | ดูรายชื่อพนักงาน | SELECT (ไม่เอา password_hash) | Employee |
| `create(data, principal)` | ★ สร้างพนักงานใหม่ | enforceRole → INSERT → จับ DUP email → Audit | Employee, AuditLog |
| `update(id, data, principal)` | แก้ไขพนักงาน | Lock → enforceUpdateRole → ตรวจ self-deactivation → UPDATE | Employee, AuditLog |

### FR/BR

- **FR:** จัดการพนักงาน (ดู, เพิ่ม, แก้ไข, ปิดบัญชี)
- **BR:** Role enforcement — ห้ามจัดการ role สูงกว่าหรือคนละสาย
- **BR:** ห้ามปิดบัญชีตัวเอง (self-deactivation prevention)
- **BR:** Email ต้องไม่ซ้ำ

---

## 14. Dashboard — KPI, สรุปข้อมูล

**ไฟล์:** `api/modules/dashboard/repository.js`

### ตารางที่ใช้

| ตาราง | หน้าที่ |
|-------|---------|
| Room | นับห้องตามสถานะ |
| Booking | นับ booking ตามสถานะ |
| BookingService | นับกิจกรรมวันนี้ |
| Service | ชื่อ + ชนิดบริการ |
| TourRound | นับทัวร์วันนี้ |
| Payment | คำนวณรายได้เดือนนี้ |

### ฟังก์ชัน

| ฟังก์ชัน | หน้าที่ | SQL หลัก | ตารางที่ใช้ |
|----------|---------|----------|------------|
| `summary()` | ★ ดึง KPI ทั้งหมด (7 query พร้อมกัน) | Promise.all([7 queries]) | Room, Booking, BookingService, Service, TourRound, Payment |

### 7 Queries ใน summary()

| # | Query | ผลลัพธ์ |
|---|-------|---------|
| 1 | roomCounts | จำนวนห้องแยกตามสถานะ (AVAILABLE, OCCUPIED, ...) |
| 2 | bookingCounts | จำนวน booking วันนี้แยกตามสถานะ |
| 3 | servicesToday | COUNT บริการวันนี้ (ไม่รวม TOUR/ATTRACTION) |
| 4 | serviceBreakdown | บริการวันนี้แยกตามชนิด |
| 5 | toursToday | COUNT ทัวร์วันนี้ |
| 6 | tourBreakdown | ทัวร์วันนี้แยกตามชื่อ |
| 7 | monthlyRevenue | รายได้เดือนนี้ = SUM(IN) − SUM(OUT) |

### สูตรคำนวณ

```
occupancyPercent = occupied / (total − outOfService) × 100
monthlyRevenue   = SUM(IN + VERIFIED) − SUM(OUT + COMPLETED)
```

### FR/BR

- **FR:** แสดงสรุปภาพรวมโรงแรม
- **BR:** Occupancy = occupied ÷ (total − outOfService)
- **BR:** Revenue = เงินเข้า − เงินคืน
- **BR:** ใช้ timezone Bangkok สำหรับ "วันนี้"

---

## 15. Audit — บันทึกการกระทำ

**ไฟล์:** `api/modules/audit/repository.js`

### ตารางที่ใช้

| ตาราง | หน้าที่ |
|-------|---------|
| AuditLog | บันทึกทุกการกระทำในระบบ |

### ฟังก์ชัน

| ฟังก์ชัน | หน้าที่ | SQL หลัก | ตารางที่ใช้ |
|----------|---------|----------|------------|
| `list({page, limit, entityType, action, employeeId})` | ดึงประวัติการกระทำ | Dynamic WHERE + COUNT + pagination | AuditLog |

### หมายเหตุ

```
ฟังก์ชัน writeAudit() ที่ "เขียน" AuditLog อยู่ใน auth/repository.js
(export ให้ทุกโมดูลเรียกใช้)

โมดูลนี้มีแค่ "อ่าน" (list) เท่านั้น
```

### FR/BR

- **FR:** ดูประวัติการกระทำในระบบ (Audit Trail)
- **BR:** ทุกการเปลี่ยนแปลงข้อมูลต้องถูกบันทึก
- **BR:** เก็บ before_data + after_data (snapshot ก่อน/หลังเปลี่ยน)

---

## 16. ภาพรวมตาราง Database ทั้งหมด

### ตาราง 19 ตาราง ใน tkc_hotel_dev

| # | ตาราง | หน้าที่ | โมดูลที่ใช้ |
|---|-------|---------|------------|
| 1 | **Customer** | บัญชีลูกค้า | auth, bookings, chat, reviews, payments, refunds |
| 2 | **Employee** | บัญชีพนักงาน | auth, employees, chat, room-operations |
| 3 | **RoomType** | ประเภทห้อง | rooms, bookings, stays, reviews |
| 4 | **Room** | ห้องจริง | rooms, stays, room-operations, dashboard |
| 5 | **Booking** | การจอง | bookings, payments, stays, services, tours, reviews, refunds |
| 6 | **BookingRoom** | ห้องในการจอง | bookings, stays, services, tours, payments |
| 7 | **BookingService** | บริการในการจอง | bookings, services, tours, dashboard |
| 8 | **RoomAssignment** | จับคู่ห้อง-booking | stays, rooms, payments |
| 9 | **RoomEvent** | เหตุการณ์ห้อง | room-operations, stays, rooms |
| 10 | **Payment** | การเงิน + คืนเงิน | payments, refunds, stays, dashboard |
| 11 | **PaymentHold** | กำหนดเวลาชำระ | payments, bookings |
| 12 | **Promotion** | โปรโมชั่นส่วนลด | promotions, bookings |
| 13 | **Service** | บริการ/ทัวร์/สถานที่ | services, tours, promotions, dashboard |
| 14 | **TourRound** | รอบทัวร์ | tours, dashboard |
| 15 | **FacilityPassUsage** | บัตรผ่านสถานที่ | services |
| 16 | **ChatMessage** | ข้อความแชท | chat |
| 17 | **Review** | รีวิว | reviews |
| 18 | **AuditLog** | บันทึกการกระทำ | audit + ทุกโมดูล (writeAudit) |
| 19 | **Session** | session ล็อกอิน | auth (จัดการผ่าน express-session) |

---

## 17. Pattern สำคัญที่ใช้ทั้งระบบ

### 17.1 Transaction Pattern

```javascript
// ทุกโมดูลใช้ตัวช่วยกลาง inTransaction ใน api/db.js (จบงาน → commit, error → rollback, คืน connection เสมอ)
import { inTransaction } from "../../db.js";

return inTransaction(this.pool, async (connection) => {
  await connection.execute("UPDATE ...", [id]);  // ใช้ connection ที่ได้รับ ห้ามใช้ this.pool
  return result;
});
// ยกเว้น financialSummary ใน payments ที่จัดการ transaction เอง เพราะต้องสลับ time zone ชั่วคราว
```

### 17.2 FOR UPDATE Locking

```sql
-- ล็อค row ก่อนแก้ไข ป้องกัน race condition
SELECT * FROM Booking WHERE booking_id = ? FOR UPDATE
```

### 17.3 Optimistic Concurrency (statusVersion)

```javascript
// ตรวจว่า version ตรงก่อนอัปเดต
if (room.statusVersion !== expectedVersion) {
    throw ApiError(409, 'ข้อมูลถูกเปลี่ยนแปลงโดยผู้อื่น');
}
// UPDATE room_status = ?, status_version = status_version + 1
```

### 17.4 Idempotency Key

```javascript
// ป้องกันส่งซ้ำ (เช่น double-click จ่ายเงิน)
// ถ้า idempotency_key เคยมีแล้ว → คืนผลลัพธ์เดิม ไม่สร้างซ้ำ
```

### 17.5 Money in Cents

```javascript
// ทุกจำนวนเงิน = integer (สตางค์)
// 1,500.00 บาท = 150000 cents
// ป้องกัน: 0.1 + 0.2 ≠ 0.3 (floating point error)
```

### 17.6 Snapshot Pricing

```javascript
// ราคา "ถ่ายภาพ" ตอนจอง → rate_snapshot_cents
// ถึงราคาห้องจะเปลี่ยน ลูกค้ายังจ่ายราคาเดิม
```

### 17.7 Soft Delete

```javascript
// ไม่ลบข้อมูลจริง — เปลี่ยน flag แทน
// is_deleted = 1 (ChatMessage)
// hidden = 1 (Review)
// is_active = 0 (Employee, Room, Promotion)
```

### 17.8 Event Chain (RoomEvent)

```
CLEANING_QUEUED → CLEANING_STARTED → CLEANING_COMPLETED
(เชื่อมผ่าน related_event_id)
```

### 17.9 AuditLog ทุกการกระทำ

```javascript
// ทุก CREATE, UPDATE, DELETE บันทึกลง AuditLog
// เก็บ: entity_type, entity_id, action, 
//       before_data (ก่อน), after_data (หลัง)
writeAudit(conn, { entityType, entityId, action, ... });
```

### 17.10 Bangkok Timezone

```javascript
// ระบบใช้ Asia/Bangkok สำหรับวันที่
// ใช้ฟังก์ชันกลางใน api/time.js (ไม่ส่งค่า = วันนี้)
import { bangkokDate } from "../../time.js";
const today = bangkokDate();  // เช่น "2026-12-30"
```

---

> **สร้างโดย:** Claude AI — สำหรับ Demo Presentation TKC Hotel
> **อัปเดต:** 2026-11-22
