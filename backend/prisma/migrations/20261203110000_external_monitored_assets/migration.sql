ALTER TABLE `assets`
    ADD COLUMN `external_monitor_key` VARCHAR(120) NULL,
    ADD UNIQUE INDEX `assets_environment_id_external_monitor_key_key` (`environment_id`, `external_monitor_key`);
