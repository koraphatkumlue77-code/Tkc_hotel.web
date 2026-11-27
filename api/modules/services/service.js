/**
 * โครงสร้างไฟล์: api/modules/services/service.js
 * หน้าที่: กฎธุรกิจของโมดูล บริการเสริม
 * ลำดับการทำงาน: รับข้อมูลที่ตรวจแล้ว → ตรวจสิทธิ์/กฎธุรกิจ → เรียก repository
 */

import { routeId } from "../payments/contracts.js";
import { serviceRoundsQuery, serviceSelection, staffServiceSelection } from "./contracts.js";

export class ServicesService {
  constructor(repository) {
    this.repository = repository;
  }

  list() {
    return this.repository.list();
  }

  listRounds(serviceId, query, principal) {
    const input = serviceRoundsQuery(query);
    return this.repository.listRounds(
      routeId(serviceId, "serviceId"), input.bookingRoomId, input.date, principal.id
    );
  }

  addMine(bookingId, body, principal) {
    return this.repository.addCustomer(
      routeId(bookingId, "bookingId"), principal.id, serviceSelection(body)
    );
  }

  cancelMine(bookingId, bookingServiceId, principal) {
    return this.repository.cancelCustomer(
      routeId(bookingId, "bookingId"),
      routeId(bookingServiceId, "bookingServiceId"),
      principal.id
    );
  }

  addStaff(bookingId, body, principal) {
    return this.repository.addStaff(
      routeId(bookingId, "bookingId"), principal.id, staffServiceSelection(body)
    );
  }
}
