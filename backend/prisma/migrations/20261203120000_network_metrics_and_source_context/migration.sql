ALTER TABLE `server_metrics`
    ADD COLUMN `network_bytes_sent` BIGINT UNSIGNED NULL,
    ADD COLUMN `network_bytes_recv` BIGINT UNSIGNED NULL;

ALTER TABLE `security_events`
    ADD COLUMN `website` VARCHAR(253) NULL;
