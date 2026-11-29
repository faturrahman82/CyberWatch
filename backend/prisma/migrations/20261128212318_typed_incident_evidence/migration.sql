-- AlterTable
ALTER TABLE `incident_evidence` ADD COLUMN `backup_record_id` BIGINT UNSIGNED NULL,
    ADD COLUMN `recovery_test_id` BIGINT UNSIGNED NULL;

-- CreateIndex
CREATE INDEX `incident_evidence_backup_record_id_idx` ON `incident_evidence`(`backup_record_id`);

-- CreateIndex
CREATE INDEX `incident_evidence_recovery_test_id_idx` ON `incident_evidence`(`recovery_test_id`);

-- AddForeignKey
ALTER TABLE `incident_evidence` ADD CONSTRAINT `incident_evidence_backup_record_id_fkey` FOREIGN KEY (`backup_record_id`) REFERENCES `backup_records`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `incident_evidence` ADD CONSTRAINT `incident_evidence_recovery_test_id_fkey` FOREIGN KEY (`recovery_test_id`) REFERENCES `recovery_tests`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
