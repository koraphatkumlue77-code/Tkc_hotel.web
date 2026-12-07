-- ============================================================================
-- โครงสร้างไฟล์: database/tkc_hotel_cloud.sql
-- หน้าที่: ไฟล์ติดตั้งฐานข้อมูลสำหรับคอนโซลเว็บที่รันทีละคำสั่งแยก session
--         สร้างตารางทั้งหมดก่อน แล้วค่อยผูก foreign key ท้ายไฟล์ จึงไม่ต้องพึ่ง FOREIGN_KEY_CHECKS
--         ในไฟล์เดียว นำเข้าได้ทั้ง MySQL 8 และ MariaDB (XAMPP / phpMyAdmin)
--
-- ต่างจาก schema.sql อย่างเดียวคือ collation:
--   schema.sql ใช้ utf8mb4_0900_ai_ci ซึ่งมีเฉพาะใน MySQL 8
--   ไฟล์นี้ใช้ utf8mb4_unicode_520_ci ซึ่งมีทั้งใน MySQL และ MariaDB
--   กฎการเรียงและเปรียบเทียบข้อความให้ผลเหมือนกันในการใช้งานทั่วไป
--
-- วิธีใช้ (phpMyAdmin): แท็บ Import เลือกไฟล์นี้ แล้วกด Import ไม่ต้องสร้างฐานก่อน
-- วิธีใช้ (command line): mysql -u root -p < tkc_hotel_portable.sql
--
-- บัญชีพนักงานตั้งต้น (รหัสผ่านอยู่ในหมายเหตุของ seed-employees.sql)
-- ============================================================================

SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 0;

-- ไม่สร้างฐานข้อมูลและไม่สั่ง USE เพราะโฮสต์ภายนอกกำหนดชื่อฐานข้อมูลมาให้แล้ว

-- ============ โครงสร้างตาราง (จาก schema.sql) ============
-- MySQL dump 10.13  Distrib 26.7.0, for macos15 (arm64)
--
-- Host: 127.0.0.1    Database: tkc_hotel_dev
-- ------------------------------------------------------
-- Server version	26.7.0

/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;
/*!40101 SET @OLD_CHARACTER_SET_RESULTS=@@CHARACTER_SET_RESULTS */;
/*!40101 SET @OLD_COLLATION_CONNECTION=@@COLLATION_CONNECTION */;
/*!50503 SET NAMES utf8mb4 */;
/*!40103 SET @OLD_TIME_ZONE=@@TIME_ZONE */;
/*!40103 SET TIME_ZONE='+00:00' */;
/*!40014 SET @OLD_UNIQUE_CHECKS=@@UNIQUE_CHECKS, UNIQUE_CHECKS=0 */;
/*!40014 SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS=0 */;
/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_AUTO_VALUE_ON_ZERO' */;
/*!40111 SET @OLD_SQL_NOTES=@@SQL_NOTES, SQL_NOTES=0 */;

--
-- Table structure for table `AuditLog`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `AuditLog` (
  `audit_log_id` bigint NOT NULL AUTO_INCREMENT,
  `entity_type` varchar(50) NOT NULL,
  `entity_id` bigint NOT NULL,
  `action` varchar(50) NOT NULL,
  `actor_type` enum('SYSTEM','CUSTOMER','EMPLOYEE') NOT NULL,
  `actor_customer_id` int DEFAULT NULL,
  `actor_employee_id` int DEFAULT NULL,
  `before_data` json DEFAULT NULL,
  `after_data` json DEFAULT NULL,
  `reason` text,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`audit_log_id`),
  KEY `fk_audit_log_customer` (`actor_customer_id`),
  KEY `idx_audit_log_target` (`entity_type`,`entity_id`,`created_at`),
  KEY `idx_audit_log_employee` (`actor_employee_id`,`created_at`),
  CONSTRAINT `chk_audit_log_actor` CHECK ((((`actor_type` = _utf8mb4'SYSTEM') and (`actor_customer_id` is null) and (`actor_employee_id` is null)) or ((`actor_type` = _utf8mb4'CUSTOMER') and (`actor_customer_id` is not null) and (`actor_employee_id` is null)) or ((`actor_type` = _utf8mb4'EMPLOYEE') and (`actor_customer_id` is null) and (`actor_employee_id` is not null))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `Booking`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `Booking` (
  `booking_id` int NOT NULL AUTO_INCREMENT,
  `booking_code` varchar(20) NOT NULL,
  `customer_id` int NOT NULL,
  `status` varchar(50) NOT NULL,
  `status_changed_at` timestamp NULL DEFAULT NULL,
  `status_changed_by` int DEFAULT NULL,
  `channel` varchar(20) DEFAULT NULL,
  `check_in_date` date NOT NULL,
  `check_out_date` date NOT NULL,
  `expected_arrival_at` timestamp NULL DEFAULT NULL,
  `hold_expires_at` timestamp NULL DEFAULT NULL,
  `proof_sent_at` timestamp NULL DEFAULT NULL,
  `deposit_rate` decimal(5,2) NOT NULL,
  `room_subtotal_snapshot` decimal(12,2) DEFAULT NULL,
  `service_subtotal_snapshot` decimal(12,2) DEFAULT NULL,
  `discount_total_snapshot` decimal(12,2) DEFAULT NULL,
  `total_snapshot` decimal(12,2) NOT NULL,
  `actual_check_in_at` timestamp NULL DEFAULT NULL,
  `actual_check_out_at` timestamp NULL DEFAULT NULL,
  `checked_in_by` int DEFAULT NULL,
  `checked_out_by` int DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`booking_id`),
  UNIQUE KEY `uq_booking_code` (`booking_code`),
  KEY `customer_id` (`customer_id`),
  KEY `fk_booking_status_changed_by` (`status_changed_by`),
  KEY `fk_booking_checked_in_by` (`checked_in_by`),
  KEY `fk_booking_checked_out_by` (`checked_out_by`),
  KEY `idx_booking_availability` (`status`,`check_in_date`,`check_out_date`,`hold_expires_at`),
  CONSTRAINT `chk_booking_date_range` CHECK ((`check_out_date` > `check_in_date`)),
  CONSTRAINT `chk_booking_snapshot_amounts` CHECK (((`total_snapshot` >= 0) and (((`room_subtotal_snapshot` is null) and (`service_subtotal_snapshot` is null) and (`discount_total_snapshot` is null)) or ((`room_subtotal_snapshot` is not null) and (`service_subtotal_snapshot` is not null) and (`discount_total_snapshot` is not null) and (`room_subtotal_snapshot` >= 0) and (`service_subtotal_snapshot` >= 0) and (`discount_total_snapshot` >= 0)))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `BookingPromotion`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `BookingPromotion` (
  `booking_promotion_id` int NOT NULL AUTO_INCREMENT,
  `booking_id` int NOT NULL,
  `promotion_id` int NOT NULL,
  `sequence_no` int NOT NULL,
  `percent_snapshot` decimal(5,2) NOT NULL,
  `base_amount_before` decimal(12,2) NOT NULL,
  `discount_amount` decimal(12,2) NOT NULL,
  `base_amount_after` decimal(12,2) NOT NULL,
  `applied_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`booking_promotion_id`),
  UNIQUE KEY `uq_booking_promotion` (`booking_id`,`promotion_id`),
  UNIQUE KEY `uq_booking_promotion_sequence` (`booking_id`,`sequence_no`),
  KEY `fk_booking_promotion_promotion` (`promotion_id`),
  CONSTRAINT `chk_booking_promotion_amounts` CHECK (((`base_amount_before` >= 0) and (`discount_amount` >= 0) and (`base_amount_after` >= 0) and (`base_amount_after` = (`base_amount_before` - `discount_amount`)))),
  CONSTRAINT `chk_booking_promotion_percent` CHECK (((`percent_snapshot` > 0) and (`percent_snapshot` <= 100))),
  CONSTRAINT `chk_booking_promotion_sequence` CHECK ((`sequence_no` > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `BookingRoom`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `BookingRoom` (
  `booking_room_id` int NOT NULL AUTO_INCREMENT,
  `booking_id` int NOT NULL,
  `room_type_id` int NOT NULL,
  `guest_count` int NOT NULL,
  `nightly_rate_snapshot` decimal(12,2) NOT NULL,
  `net_amount` decimal(12,2) NOT NULL,
  PRIMARY KEY (`booking_room_id`),
  KEY `booking_id` (`booking_id`),
  KEY `room_type_id` (`room_type_id`),
  CONSTRAINT `chk_booking_room_values` CHECK (((`guest_count` > 0) and (`nightly_rate_snapshot` >= 0) and (`net_amount` >= 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `BookingService`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `BookingService` (
  `booking_service_id` int NOT NULL AUTO_INCREMENT,
  `booking_id` int NOT NULL,
  `service_id` int NOT NULL,
  `added_by` int DEFAULT NULL,
  `selected_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `status` varchar(30) NOT NULL DEFAULT 'SELECTED',
  PRIMARY KEY (`booking_service_id`),
  KEY `service_type` (`service_id`),
  KEY `added_by` (`added_by`),
  KEY `idx_booking_service_booking_status` (`booking_id`,`status`,`service_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `ChatMessage`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `ChatMessage` (
  `message_id` int NOT NULL AUTO_INCREMENT,
  `customer_id` int NOT NULL,
  `sender_type` enum('CUSTOMER','EMPLOYEE') NOT NULL,
  `sender_employee_id` int DEFAULT NULL,
  `message_text` text NOT NULL,
  `sent_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `read_at` timestamp NULL DEFAULT NULL,
  PRIMARY KEY (`message_id`),
  KEY `fk_chat_message_employee` (`sender_employee_id`),
  KEY `idx_chat_message_customer_time` (`customer_id`,`sent_at`),
  CONSTRAINT `chk_chat_message_sender` CHECK ((((`sender_type` = _utf8mb4'CUSTOMER') and (`sender_employee_id` is null)) or ((`sender_type` = _utf8mb4'EMPLOYEE') and (`sender_employee_id` is not null))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `Customer`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `Customer` (
  `customer_id` int NOT NULL AUTO_INCREMENT,
  `user_id` int DEFAULT NULL COMMENT 'Legacy account reference; API Plan B does not use this column',
  `full_name` varchar(150) NOT NULL,
  `email` varchar(255) DEFAULT NULL,
  `phone` varchar(20) NOT NULL,
  `identity_type` varchar(20) NOT NULL,
  `identity_number` varchar(30) NOT NULL,
  `password_hash` varchar(255) DEFAULT NULL,
  `member_status` enum('WALK_IN','ACTIVE','SUSPENDED') NOT NULL DEFAULT 'WALK_IN',
  `registered_at` timestamp NULL DEFAULT NULL,
  `last_login_at` timestamp NULL DEFAULT NULL,
  `active` tinyint(1) NOT NULL DEFAULT '1',
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`customer_id`),
  UNIQUE KEY `uq_customer_email` (`email`),
  CONSTRAINT `chk_customer_member_credentials` CHECK (((`member_status` = _utf8mb4'WALK_IN') or ((`email` is not null) and (`password_hash` is not null))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `Employee`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `Employee` (
  `employee_id` int NOT NULL AUTO_INCREMENT,
  `department_name` varchar(100) NOT NULL,
  `role_name` varchar(100) NOT NULL,
  `name` varchar(150) NOT NULL,
  `email` varchar(255) NOT NULL,
  `password_hash` varchar(255) NOT NULL,
  `active` tinyint(1) NOT NULL DEFAULT '1',
  PRIMARY KEY (`employee_id`),
  UNIQUE KEY `email` (`email`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `Payment`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `Payment` (
  `payment_id` int NOT NULL AUTO_INCREMENT,
  `related_payment_id` int DEFAULT NULL,
  `booking_id` int NOT NULL,
  `transaction_type` enum('PAYMENT','DEPOSIT','BALANCE','FULL_PAYMENT','SERVICE_PAYMENT','REFUND_REQUEST','REFUND_PAYOUT') NOT NULL DEFAULT 'PAYMENT',
  `direction` enum('IN','OUT','NONE') NOT NULL DEFAULT 'IN',
  `verified_by` int DEFAULT NULL,
  `method` varchar(30) DEFAULT NULL,
  `amount` decimal(12,2) NOT NULL,
  `status` varchar(30) NOT NULL,
  `proof_reference` varchar(500) DEFAULT NULL,
  `submitted_at` timestamp NOT NULL,
  `auto_check_result` text,
  `verified_at` timestamp NULL DEFAULT NULL,
  `requested_by` int DEFAULT NULL,
  `requested_at` timestamp NULL DEFAULT NULL,
  `request_reason` text,
  `approved_by` int DEFAULT NULL,
  `approved_at` timestamp NULL DEFAULT NULL,
  `processed_by` int DEFAULT NULL,
  `processed_at` timestamp NULL DEFAULT NULL,
  `rejection_reason` varchar(250) DEFAULT NULL,
  `idempotency_key` varchar(100) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`payment_id`),
  UNIQUE KEY `uq_payment_idempotency_key` (`idempotency_key`),
  KEY `verified_by` (`verified_by`),
  KEY `fk_payment_related_payment` (`related_payment_id`),
  KEY `fk_payment_requested_by` (`requested_by`),
  KEY `fk_payment_approved_by` (`approved_by`),
  KEY `fk_payment_processed_by` (`processed_by`),
  KEY `idx_payment_booking_status` (`booking_id`,`status`,`transaction_type`),
  CONSTRAINT `chk_payment_amount_positive` CHECK ((`amount` > 0)),
  CONSTRAINT `chk_payment_direction` CHECK ((((`transaction_type` = _utf8mb4'REFUND_REQUEST') and (`direction` = _utf8mb4'NONE')) or ((`transaction_type` = _utf8mb4'REFUND_PAYOUT') and (`direction` = _utf8mb4'OUT')) or ((`transaction_type` not in (_utf8mb4'REFUND_REQUEST',_utf8mb4'REFUND_PAYOUT')) and (`direction` = _utf8mb4'IN')))),
  CONSTRAINT `chk_payment_method` CHECK (((`transaction_type` = _utf8mb4'REFUND_REQUEST') or (`method` is not null))),
  CONSTRAINT `chk_payment_refund_reference` CHECK (((`transaction_type` not in (_utf8mb4'REFUND_REQUEST',_utf8mb4'REFUND_PAYOUT')) or (`related_payment_id` is not null))),
  CONSTRAINT `chk_payment_refund_request` CHECK (((`transaction_type` <> _utf8mb4'REFUND_REQUEST') or ((`requested_by` is not null) and (`requested_at` is not null) and (`request_reason` is not null) and (`method` is null))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `Promotion`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `Promotion` (
  `promotion_id` int NOT NULL AUTO_INCREMENT,
  `code` varchar(50) NOT NULL,
  `name` varchar(150) NOT NULL,
  `discount_percent` decimal(5,2) NOT NULL,
  `priority` int NOT NULL DEFAULT '0',
  `valid_from` timestamp NULL DEFAULT NULL,
  `valid_until` timestamp NULL DEFAULT NULL,
  `active` tinyint(1) NOT NULL DEFAULT '1',
  `created_by` int DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`promotion_id`),
  UNIQUE KEY `uq_promotion_code` (`code`),
  KEY `fk_promotion_created_by` (`created_by`),
  CONSTRAINT `chk_promotion_percent` CHECK (((`discount_percent` > 0) and (`discount_percent` <= 100))),
  CONSTRAINT `chk_promotion_period` CHECK (((`valid_until` is null) or (`valid_from` is null) or (`valid_until` > `valid_from`)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `Review`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `Review` (
  `review_id` int NOT NULL AUTO_INCREMENT,
  `booking_id` int NOT NULL,
  `rating` tinyint NOT NULL,
  `content` text NOT NULL,
  `status` enum('PUBLISHED','HIDDEN') NOT NULL DEFAULT 'PUBLISHED',
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `hidden_by` int DEFAULT NULL,
  `hidden_at` timestamp NULL DEFAULT NULL,
  `hidden_reason` varchar(500) DEFAULT NULL,
  PRIMARY KEY (`review_id`),
  KEY `fk_review_hidden_by` (`hidden_by`),
  KEY `idx_review_booking_status` (`booking_id`,`status`,`created_at`),
  CONSTRAINT `chk_review_hidden_metadata` CHECK (((`status` = _utf8mb4'PUBLISHED') or ((`hidden_at` is not null) and (`hidden_reason` is not null)))),
  CONSTRAINT `chk_review_rating` CHECK ((`rating` between 1 and 5))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `Room`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `Room` (
  `room_id` int NOT NULL AUTO_INCREMENT,
  `room_type_id` int NOT NULL,
  `room_code` varchar(20) NOT NULL,
  `current_status` varchar(100) NOT NULL DEFAULT 'AVAILABLE',
  `status_changed_at` timestamp NULL DEFAULT NULL,
  `status_changed_by` int DEFAULT NULL,
  `status_reason` varchar(250) DEFAULT NULL,
  `status_version` int NOT NULL DEFAULT '0',
  `area` varchar(100) DEFAULT NULL,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`room_id`),
  UNIQUE KEY `room_code` (`room_code`),
  KEY `fk_room_status_changed_by` (`status_changed_by`),
  KEY `idx_room_type_status` (`room_type_id`,`current_status`),
  CONSTRAINT `chk_room_current_status` CHECK ((`current_status` in (_utf8mb4'AVAILABLE',_utf8mb4'OCCUPIED',_utf8mb4'NEEDS_CLEANING',_utf8mb4'OUT_OF_SERVICE'))),
  CONSTRAINT `chk_room_status_version` CHECK ((`status_version` >= 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `RoomAssignment`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `RoomAssignment` (
  `assignment_id` int NOT NULL AUTO_INCREMENT,
  `booking_room_id` int NOT NULL,
  `room_id` int NOT NULL,
  `assigned_by` int NOT NULL,
  `approved_by` int DEFAULT NULL,
  `effective_from` timestamp NOT NULL,
  `effective_to` timestamp NULL DEFAULT NULL,
  `reason` text,
  `assigned_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`assignment_id`),
  KEY `booking_room_id` (`booking_room_id`),
  KEY `room_id` (`room_id`),
  KEY `assigned_by` (`assigned_by`),
  KEY `approved_by` (`approved_by`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `RoomEvent`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `RoomEvent` (
  `room_event_id` int NOT NULL AUTO_INCREMENT,
  `room_id` int NOT NULL,
  `booking_room_id` int DEFAULT NULL,
  `event_type` enum('CLEANING_QUEUED','CLEANING_STARTED','CLEANING_COMPLETED','DAMAGE_REPORTED','DAMAGE_REVIEWED','DAMAGE_RESOLVED','ROOM_CLOSED','ROOM_REOPENED') NOT NULL,
  `status` varchar(30) DEFAULT NULL,
  `employee_id` int DEFAULT NULL,
  `related_event_id` int DEFAULT NULL,
  `item` varchar(150) DEFAULT NULL,
  `description` text,
  `photo_reference` varchar(500) DEFAULT NULL,
  `reason` text,
  `started_at` timestamp NULL DEFAULT NULL,
  `completed_at` timestamp NULL DEFAULT NULL,
  `effective_from` timestamp NULL DEFAULT NULL,
  `effective_to` timestamp NULL DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`room_event_id`),
  KEY `fk_room_event_booking_room` (`booking_room_id`),
  KEY `fk_room_event_employee` (`employee_id`),
  KEY `fk_room_event_related_event` (`related_event_id`),
  KEY `idx_room_event_room_created` (`room_id`,`created_at`,`event_type`),
  CONSTRAINT `chk_room_event_period` CHECK (((`effective_to` is null) or (`effective_from` is null) or (`effective_to` > `effective_from`))),
  CONSTRAINT `chk_room_event_times` CHECK (((`completed_at` is null) or (`started_at` is null) or (`completed_at` >= `started_at`)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `RoomType`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `RoomType` (
  `room_type_id` int NOT NULL AUTO_INCREMENT,
  `type_name` varchar(50) NOT NULL,
  `capacity` int NOT NULL,
  `price_per_night` decimal(12,2) NOT NULL,
  `breakfast_daily_rate` decimal(12,2) NOT NULL,
  PRIMARY KEY (`room_type_id`),
  CONSTRAINT `chk_room_type_values` CHECK (((`capacity` > 0) and (`price_per_night` >= 0) and (`breakfast_daily_rate` >= 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `Service`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `Service` (
  `service_id` int NOT NULL AUTO_INCREMENT,
  `name` varchar(100) NOT NULL,
  `service_kind` enum('OTHER','BREAKFAST','FITNESS','SAUNA','POOL','TOUR','ATTRACTION') NOT NULL DEFAULT 'OTHER',
  `description` text,
  `image_reference` varchar(500) DEFAULT NULL,
  `season` varchar(30) DEFAULT NULL,
  `visible` tinyint(1) NOT NULL DEFAULT '1',
  `schedule_json` json DEFAULT NULL,
  `charge_unit` varchar(30) NOT NULL,
  `default_rate` decimal(12,2) NOT NULL,
  `included_in_room` tinyint(1) NOT NULL DEFAULT '0',
  `active` tinyint(1) NOT NULL DEFAULT '1',
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`service_id`),
  UNIQUE KEY `uq_service_name` (`name`),
  CONSTRAINT `chk_service_rate_non_negative` CHECK ((`default_rate` >= 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `ServiceUsage`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `ServiceUsage` (
  `service_usage_id` int NOT NULL AUTO_INCREMENT,
  `booking_service_id` int NOT NULL,
  `booking_room_id` int NOT NULL,
  `usage_date` date DEFAULT NULL,
  `start_time` time DEFAULT NULL,
  `unit_price_snapshot` decimal(12,2) NOT NULL,
  `quantity` int NOT NULL DEFAULT '1',
  `status` varchar(30) NOT NULL DEFAULT 'ACTIVE',
  PRIMARY KEY (`service_usage_id`),
  KEY `booking_service_id` (`booking_service_id`),
  KEY `booking_room_id` (`booking_room_id`),
  CONSTRAINT `chk_service_usage_values` CHECK (((`unit_price_snapshot` >= 0) and (`quantity` > 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `TourReservation`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `TourReservation` (
  `tour_reservation_id` int NOT NULL AUTO_INCREMENT,
  `booking_id` int NOT NULL,
  `tour_round_id` int NOT NULL,
  `participant_code` varchar(100) NOT NULL,
  `participant_name` varchar(150) DEFAULT NULL,
  `usage_sequence_for_day` int NOT NULL DEFAULT '1',
  `unit_price_snapshot` decimal(12,2) NOT NULL DEFAULT '50.00',
  `recorded_by` int DEFAULT NULL,
  `status` varchar(30) NOT NULL DEFAULT 'PENDING_PAYMENT',
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`tour_reservation_id`),
  UNIQUE KEY `uq_tour_reservation_participant` (`booking_id`,`tour_round_id`,`participant_code`),
  KEY `recorded_by` (`recorded_by`),
  KEY `idx_tour_reservation_round_status` (`tour_round_id`,`status`),
  CONSTRAINT `chk_tour_unit_price` CHECK ((`unit_price_snapshot` >= 0)),
  CONSTRAINT `chk_tour_usage_sequence` CHECK ((`usage_sequence_for_day` > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `TourRound`
--

/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `TourRound` (
  `tour_round_id` int NOT NULL AUTO_INCREMENT,
  `service_id` int NOT NULL,
  `tour_date` date NOT NULL,
  `start_time` time NOT NULL,
  `capacity` int NOT NULL DEFAULT '10',
  `status` enum('OPEN','CLOSED','CANCELLED') NOT NULL DEFAULT 'OPEN',
  `created_by` int DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`tour_round_id`),
  UNIQUE KEY `uq_tour_round` (`service_id`,`tour_date`,`start_time`),
  KEY `fk_tour_round_created_by` (`created_by`),
  KEY `idx_tour_round_date_status` (`tour_date`,`status`,`start_time`),
  CONSTRAINT `chk_tour_round_capacity` CHECK ((`capacity` > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_520_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40103 SET TIME_ZONE=@OLD_TIME_ZONE */;

/*!40101 SET SQL_MODE=@OLD_SQL_MODE */;
/*!40014 SET FOREIGN_KEY_CHECKS=@OLD_FOREIGN_KEY_CHECKS */;
/*!40014 SET UNIQUE_CHECKS=@OLD_UNIQUE_CHECKS */;
/*!40101 SET CHARACTER_SET_CLIENT=@OLD_CHARACTER_SET_CLIENT */;
/*!40101 SET CHARACTER_SET_RESULTS=@OLD_CHARACTER_SET_RESULTS */;
/*!40101 SET COLLATION_CONNECTION=@OLD_COLLATION_CONNECTION */;
/*!40111 SET SQL_NOTES=@OLD_SQL_NOTES */;

-- Dump completed on 2026-11-15 23:44:40

-- ============ ข้อมูลตัวอย่าง (จาก seed.sql) ============
-- ============================================================================
-- ข้อมูลเริ่มต้นสำหรับ development/test
-- ลำดับ: ประเภทห้อง → ห้องจริง → แคตตาล็อกบริการและข้อมูลประกอบ
-- ใช้หลังสร้าง schema ใหม่และก่อนรันการทดสอบที่ต้องใช้ข้อมูลตัวอย่าง
-- ============================================================================

INSERT INTO RoomType
    (room_type_id, type_name, capacity, price_per_night, breakfast_daily_rate)
VALUES
    (1, 'Standard Room', 2, 1000.00, 350.00),
    (2, 'Deluxe Room', 2, 2000.00, 350.00),
    (3, 'Superior Room', 3, 1500.00, 350.00),
    (4, 'Family Room', 6, 4500.00, 500.00);

INSERT INTO Room (room_type_id, room_code, current_status)
WITH RECURSIVE room_numbers AS (
    SELECT 1 AS n
    UNION ALL
    SELECT n + 1 FROM room_numbers WHERE n < 300
),
room_ranges AS (
    SELECT 1 AS room_type_id, 'Std' AS prefix, 300 AS room_count
    UNION ALL SELECT 2, 'Dlx', 250
    UNION ALL SELECT 3, 'Sup', 150
    UNION ALL SELECT 4, 'Fam', 100
)
SELECT room_type_id, CONCAT(prefix, LPAD(n, 3, '0')), 'AVAILABLE'
FROM room_ranges
JOIN room_numbers ON n <= room_count;

INSERT INTO Service
    (service_id, name, service_kind, charge_unit, default_rate,
     included_in_room, active, description, schedule_json)
VALUES
    (1, 'อาหารเช้า', 'BREAKFAST', 'PER_ROOM_PER_DAY', 0.00, FALSE, TRUE,
     'Breakfast add-on; rate is snapshotted from the selected room type', NULL),
    (2, 'สระว่ายน้ำ', 'POOL', 'INCLUDED', 0.00, TRUE, TRUE,
     'Hotel swimming pool', NULL),
    (3, 'ฟิตเนส', 'FITNESS', 'PER_PERSON_PER_ROUND', 500.00, FALSE, TRUE,
     'Fitness access charged per person per round',
     JSON_OBJECT('times', JSON_ARRAY('07:00', '09:00', '12:00', '15:00', '18:00', '20:30'), 'capacity', 40)),
    (4, 'ซาวน่า', 'SAUNA', 'PER_PERSON_PER_ROUND', 300.00, FALSE, TRUE,
     'Sauna access charged per person per round',
     JSON_OBJECT('times', JSON_ARRAY('07:00', '12:00', '17:30', '18:30', '19:30', '20:30'))),
    (5, 'เที่ยวตลาดกลางคืน', 'TOUR', 'PER_PERSON_PER_ROUND', 0.00, FALSE, TRUE,
     'Free night-market shuttle',
     JSON_OBJECT('location', 'ตลาดกลางคืน', 'times', JSON_ARRAY('19:30', '20:00', '20:30'), 'capacity', 10)),
    (6, 'ชมพระอาทิตย์ตก - เกาะสวรรค์', 'TOUR', 'PER_PERSON_PER_ROUND', 0.00, FALSE, TRUE,
     'Free sunset shuttle to Paradise Island',
     JSON_OBJECT('location', 'เกาะสวรรค์', 'times', JSON_ARRAY('15:30', '16:00', '16:30', '17:00', '17:30', '18:00', '18:30'), 'capacity', 10)),
    (7, 'ชมพระอาทิตย์ตก - ริมชายหาด', 'TOUR', 'PER_PERSON_PER_ROUND', 0.00, FALSE, TRUE,
     'Free sunset shuttle to the beach',
     JSON_OBJECT('location', 'ริมชายหาด', 'times', JSON_ARRAY('15:30', '16:00', '16:30', '17:00', '17:30', '18:00', '18:30'), 'capacity', 10));


-- ============ บัญชีพนักงาน (จาก seed-employees.sql) ============
-- ============================================================================
-- โครงสร้างไฟล์: database/seed-employees.sql
-- หน้าที่: สร้างบัญชีพนักงานตั้งต้นครบ 5 role สำหรับเครื่องที่ติดตั้งใหม่
-- ลำดับการทำงาน: เลือก schema → เพิ่ม/ปรับบัญชีพนักงาน → ตรวจผลลัพธ์
-- ใช้หลัง schema.sql และ seed.sql
--
-- รหัสผ่านของแต่ละบัญชี (ตรงกับ password_hash ด้านล่าง):
--   superadmin@tkc-hotel.local      TkcAdmin#2026!A7
--   reception@tkc-hotel.local       TkcReception#2026!R8
--   accounting@tkc-hotel.local      TkcAccounting#2026!C9
--   housekeeping@tkc-hotel.local    TkcHousekeeping#2026!H6
--   management@tkc-hotel.local      TkcManagement#2026!M5
--
-- hash สร้างด้วย bcryptjs cost 12 ให้ตรงกับ AuthService ใน api/modules/auth/service.js
-- บัญชีชุดนี้มีไว้สำหรับเครื่อง local และการสาธิตเท่านั้น ห้ามใช้บน production
-- ไฟล์นี้รันซ้ำได้ การรันซ้ำจะรีเซ็ตรหัสผ่านและ role กลับเป็นค่าตั้งต้นในไฟล์นี้
-- ============================================================================

-- (ตัด USE ออก ใช้ฐานข้อมูลที่โฮสต์สร้างให้)

INSERT INTO Employee
    (department_name, role_name, name, email, password_hash, active)
VALUES
    ('Administration', 'SUPERADMIN', 'System Administrator',
     'superadmin@tkc-hotel.local',
     '$2b$12$oAyJkpyZdptr1wR2QXocR.seU2XQla0wlGHy.VXZNXGl0t7J.yDSa', 1),
    ('Front Office', 'RECEPTION', 'Reception Staff',
     'reception@tkc-hotel.local',
     '$2b$12$dFDDpVS8Qgy8Eh6icJVFFeZ6WOQc18sHG6gNOrEk1pxwtXTekSlMG', 1),
    ('Accounting', 'ACCOUNTING', 'Accounting Staff',
     'accounting@tkc-hotel.local',
     '$2b$12$XZBypQD1mbK7SC1ucMhd6u.BKpVMLWAHn32VK1nFlzbSI6RZQbpS.', 1),
    ('Housekeeping', 'HOUSEKEEPING', 'Housekeeping Staff',
     'housekeeping@tkc-hotel.local',
     '$2b$12$t/ijZctmqpGjXjhjOeYxhOYjHLkQBg7GtEi2bdYKctmYGWvblTH/O', 1),
    ('Management', 'MANAGEMENT', 'Management Staff',
     'management@tkc-hotel.local',
     '$2b$12$bV/QtdsQnZTrkHlQfa7Esu3dMerVQL8IWHKmuohvT6zIGuzcYik/m', 1)
ON DUPLICATE KEY UPDATE
    department_name = VALUES(department_name),
    role_name       = VALUES(role_name),
    name            = VALUES(name),
    password_hash   = VALUES(password_hash),
    active          = 1;

-- ตรวจผล: ต้องได้ 5 แถว role ละ 1 บัญชี และ active = 1 ทั้งหมด
SELECT employee_id, department_name, role_name, email, active
FROM Employee
ORDER BY employee_id;

SET FOREIGN_KEY_CHECKS = 1;

-- ============================================================================
-- ผูก foreign key ทั้งหมด หลังจากตารางถูกสร้างครบแล้ว
-- ============================================================================

ALTER TABLE `AuditLog` ADD CONSTRAINT `fk_audit_log_customer` FOREIGN KEY (`actor_customer_id`) REFERENCES `Customer` (`customer_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `AuditLog` ADD CONSTRAINT `fk_audit_log_employee` FOREIGN KEY (`actor_employee_id`) REFERENCES `Employee` (`employee_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `Booking` ADD CONSTRAINT `booking_ibfk_1` FOREIGN KEY (`customer_id`) REFERENCES `Customer` (`customer_id`);
ALTER TABLE `Booking` ADD CONSTRAINT `fk_booking_checked_in_by` FOREIGN KEY (`checked_in_by`) REFERENCES `Employee` (`employee_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `Booking` ADD CONSTRAINT `fk_booking_checked_out_by` FOREIGN KEY (`checked_out_by`) REFERENCES `Employee` (`employee_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `Booking` ADD CONSTRAINT `fk_booking_status_changed_by` FOREIGN KEY (`status_changed_by`) REFERENCES `Employee` (`employee_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `BookingPromotion` ADD CONSTRAINT `fk_booking_promotion_booking` FOREIGN KEY (`booking_id`) REFERENCES `Booking` (`booking_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `BookingPromotion` ADD CONSTRAINT `fk_booking_promotion_promotion` FOREIGN KEY (`promotion_id`) REFERENCES `Promotion` (`promotion_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `BookingRoom` ADD CONSTRAINT `bookingroom_ibfk_1` FOREIGN KEY (`booking_id`) REFERENCES `Booking` (`booking_id`);
ALTER TABLE `BookingRoom` ADD CONSTRAINT `bookingroom_ibfk_2` FOREIGN KEY (`room_type_id`) REFERENCES `RoomType` (`room_type_id`);
ALTER TABLE `BookingService` ADD CONSTRAINT `bookingservice_ibfk_1` FOREIGN KEY (`booking_id`) REFERENCES `Booking` (`booking_id`);
ALTER TABLE `BookingService` ADD CONSTRAINT `bookingservice_ibfk_2` FOREIGN KEY (`service_id`) REFERENCES `Service` (`service_id`);
ALTER TABLE `BookingService` ADD CONSTRAINT `bookingservice_ibfk_3` FOREIGN KEY (`added_by`) REFERENCES `Employee` (`employee_id`);
ALTER TABLE `ChatMessage` ADD CONSTRAINT `fk_chat_message_customer` FOREIGN KEY (`customer_id`) REFERENCES `Customer` (`customer_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `ChatMessage` ADD CONSTRAINT `fk_chat_message_employee` FOREIGN KEY (`sender_employee_id`) REFERENCES `Employee` (`employee_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `Payment` ADD CONSTRAINT `fk_payment_approved_by` FOREIGN KEY (`approved_by`) REFERENCES `Employee` (`employee_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `Payment` ADD CONSTRAINT `fk_payment_processed_by` FOREIGN KEY (`processed_by`) REFERENCES `Employee` (`employee_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `Payment` ADD CONSTRAINT `fk_payment_related_payment` FOREIGN KEY (`related_payment_id`) REFERENCES `Payment` (`payment_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `Payment` ADD CONSTRAINT `fk_payment_requested_by` FOREIGN KEY (`requested_by`) REFERENCES `Employee` (`employee_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `Payment` ADD CONSTRAINT `payment_ibfk_1` FOREIGN KEY (`booking_id`) REFERENCES `Booking` (`booking_id`);
ALTER TABLE `Payment` ADD CONSTRAINT `payment_ibfk_2` FOREIGN KEY (`verified_by`) REFERENCES `Employee` (`employee_id`);
ALTER TABLE `Promotion` ADD CONSTRAINT `fk_promotion_created_by` FOREIGN KEY (`created_by`) REFERENCES `Employee` (`employee_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `Review` ADD CONSTRAINT `fk_review_booking` FOREIGN KEY (`booking_id`) REFERENCES `Booking` (`booking_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `Review` ADD CONSTRAINT `fk_review_hidden_by` FOREIGN KEY (`hidden_by`) REFERENCES `Employee` (`employee_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `Room` ADD CONSTRAINT `fk_room_status_changed_by` FOREIGN KEY (`status_changed_by`) REFERENCES `Employee` (`employee_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `Room` ADD CONSTRAINT `room_ibfk_1` FOREIGN KEY (`room_type_id`) REFERENCES `RoomType` (`room_type_id`);
ALTER TABLE `RoomAssignment` ADD CONSTRAINT `roomassignment_ibfk_1` FOREIGN KEY (`booking_room_id`) REFERENCES `BookingRoom` (`booking_room_id`);
ALTER TABLE `RoomAssignment` ADD CONSTRAINT `roomassignment_ibfk_2` FOREIGN KEY (`room_id`) REFERENCES `Room` (`room_id`);
ALTER TABLE `RoomAssignment` ADD CONSTRAINT `roomassignment_ibfk_3` FOREIGN KEY (`assigned_by`) REFERENCES `Employee` (`employee_id`);
ALTER TABLE `RoomAssignment` ADD CONSTRAINT `roomassignment_ibfk_4` FOREIGN KEY (`approved_by`) REFERENCES `Employee` (`employee_id`);
ALTER TABLE `RoomEvent` ADD CONSTRAINT `fk_room_event_booking_room` FOREIGN KEY (`booking_room_id`) REFERENCES `BookingRoom` (`booking_room_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `RoomEvent` ADD CONSTRAINT `fk_room_event_employee` FOREIGN KEY (`employee_id`) REFERENCES `Employee` (`employee_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `RoomEvent` ADD CONSTRAINT `fk_room_event_related_event` FOREIGN KEY (`related_event_id`) REFERENCES `RoomEvent` (`room_event_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `RoomEvent` ADD CONSTRAINT `fk_room_event_room` FOREIGN KEY (`room_id`) REFERENCES `Room` (`room_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `ServiceUsage` ADD CONSTRAINT `serviceusage_ibfk_1` FOREIGN KEY (`booking_service_id`) REFERENCES `BookingService` (`booking_service_id`);
ALTER TABLE `ServiceUsage` ADD CONSTRAINT `serviceusage_ibfk_2` FOREIGN KEY (`booking_room_id`) REFERENCES `BookingRoom` (`booking_room_id`);
ALTER TABLE `TourReservation` ADD CONSTRAINT `fk_tour_reservation_round` FOREIGN KEY (`tour_round_id`) REFERENCES `TourRound` (`tour_round_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `TourReservation` ADD CONSTRAINT `tourreservation_ibfk_1` FOREIGN KEY (`booking_id`) REFERENCES `Booking` (`booking_id`);
ALTER TABLE `TourReservation` ADD CONSTRAINT `tourreservation_ibfk_2` FOREIGN KEY (`recorded_by`) REFERENCES `Employee` (`employee_id`);
ALTER TABLE `TourRound` ADD CONSTRAINT `fk_tour_round_created_by` FOREIGN KEY (`created_by`) REFERENCES `Employee` (`employee_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `TourRound` ADD CONSTRAINT `fk_tour_round_service` FOREIGN KEY (`service_id`) REFERENCES `Service` (`service_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
