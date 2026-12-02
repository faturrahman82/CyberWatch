CREATE TABLE `traffic_windows` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `asset_id` BIGINT UNSIGNED NOT NULL,
    `window_start` DATETIME(3) NOT NULL,
    `received_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `request_count` INTEGER UNSIGNED NOT NULL,
    `error_5xx_count` INTEGER UNSIGNED NOT NULL,
    UNIQUE INDEX `traffic_windows_asset_id_window_start_key`(`asset_id`, `window_start`),
    INDEX `traffic_windows_received_at_idx`(`received_at`),
    PRIMARY KEY (`id`),
    CONSTRAINT `traffic_windows_asset_id_fkey` FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `security_events`
    ADD COLUMN `source_ref_redacted` VARCHAR(160) NULL,
    ADD INDEX `security_events_source_ref_observed_idx`(`environment_id`, `category`, `source_ref_redacted`, `observed_at`);

ALTER TABLE `alerts` ADD COLUMN `evidence` JSON NULL;

INSERT INTO `detection_rules` (`key`, `name`, `category`, `config`, `updated_at`)
SELECT defaults.`key`, defaults.`name`, defaults.`key`, defaults.`config`, CURRENT_TIMESTAMP(3)
FROM (
  SELECT 'security.http_traffic_anomaly' AS `key`, 'Dugaan lonjakan trafik HTTP' AS `name`, JSON_OBJECT('request_threshold', 120, 'error_rate_percent', 20, 'burst_multiplier', 2, 'severity', 'high') AS `config`
  UNION ALL
  SELECT 'security.password_spray', 'Dugaan password spray', JSON_OBJECT('threshold', 5, 'window_minutes', 5, 'severity', 'high')
) AS defaults
WHERE NOT EXISTS (SELECT 1 FROM `detection_rules` AS rule WHERE rule.`key` = defaults.`key`);

INSERT INTO `rule_versions` (`rule_id`, `version`, `config`)
SELECT rule.`id`, rule.`version`, rule.`config`
FROM `detection_rules` AS rule
WHERE rule.`key` IN ('security.http_traffic_anomaly', 'security.password_spray')
  AND NOT EXISTS (
    SELECT 1 FROM `rule_versions` AS history
    WHERE history.`rule_id` = rule.`id` AND history.`version` = rule.`version`
  );
