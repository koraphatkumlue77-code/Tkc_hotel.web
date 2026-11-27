/**
 * โครงสร้างไฟล์: api/modules/reviews/routes.js
 * หน้าที่: ประกาศ HTTP endpoints ของโมดูล รีวิว
 * ลำดับการทำงาน: รับ Request → middleware/validation → service → ส่ง Response
 */

// HTTP endpoints สำหรับอ่าน/สร้าง/ซ่อนรีวิว; เงื่อนไขอยู่ service.js
import { Router } from "express"; import { requireRoles } from "../auth/session.js"; import { ReviewsRepository } from "./repository.js"; import { ReviewsService } from "./service.js";
export function createReviewsModule({pool,authenticate}){const s=new ReviewsService(new ReviewsRepository(pool));const r=Router();r.get("/reviews",asyncHandler(async(q,p)=>p.json(await s.list(q.query))));r.post("/bookings/:bookingId/reviews",authenticate,requireRoles("customer"),asyncHandler(async(q,p)=>p.status(201).json({data:await s.create(q.params.bookingId,q.body,q.principal)})));r.post("/staff/reviews/:reviewId/hide",authenticate,requireRoles("superadmin"),asyncHandler(async(q,p)=>p.json({data:await s.hide(q.params.reviewId,q.body,q.principal)})));return{router:r};} function asyncHandler(h){return(q,p,n)=>Promise.resolve(h(q,p,n)).catch(n);}
