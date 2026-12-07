ALTER TABLE `ServiceUsage` ADD CONSTRAINT `serviceusage_ibfk_1` FOREIGN KEY (`booking_service_id`) REFERENCES `BookingService` (`booking_service_id`);
ALTER TABLE `ServiceUsage` ADD CONSTRAINT `serviceusage_ibfk_2` FOREIGN KEY (`booking_room_id`) REFERENCES `BookingRoom` (`booking_room_id`);
ALTER TABLE `TourReservation` ADD CONSTRAINT `fk_tour_reservation_round` FOREIGN KEY (`tour_round_id`) REFERENCES `TourRound` (`tour_round_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `TourReservation` ADD CONSTRAINT `tourreservation_ibfk_1` FOREIGN KEY (`booking_id`) REFERENCES `Booking` (`booking_id`);
ALTER TABLE `TourReservation` ADD CONSTRAINT `tourreservation_ibfk_2` FOREIGN KEY (`recorded_by`) REFERENCES `Employee` (`employee_id`);
ALTER TABLE `TourRound` ADD CONSTRAINT `fk_tour_round_created_by` FOREIGN KEY (`created_by`) REFERENCES `Employee` (`employee_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE `TourRound` ADD CONSTRAINT `fk_tour_round_service` FOREIGN KEY (`service_id`) REFERENCES `Service` (`service_id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
