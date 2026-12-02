ALTER TABLE `services`
  ADD COLUMN `probe_status` VARCHAR(16) NULL,
  ADD COLUMN `probe_observed_at` DATETIME(3) NULL,
  ADD COLUMN `probe_streak` INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN `probe_streak_started_at` DATETIME(3) NULL;

INSERT INTO `detection_rules` (`key`, `name`, `category`, `config`, `updated_at`)
SELECT defaults.`key`, defaults.`name`, defaults.`key`,
       JSON_OBJECT('consecutive_failures', 3, 'severity', 'high'), CURRENT_TIMESTAMP(3)
FROM (
  SELECT 'service.mysql_laragon' AS `key`, 'Layanan MySQL tidak tersedia' AS `name`
  UNION ALL
  SELECT 'service.cyberwatch_api', 'Layanan API CyberWatch tidak tersedia'
) AS defaults
WHERE NOT EXISTS (SELECT 1 FROM `detection_rules` AS rule WHERE rule.`key` = defaults.`key`);

INSERT INTO `rule_versions` (`rule_id`, `version`, `config`)
SELECT rule.`id`, rule.`version`, rule.`config`
FROM `detection_rules` AS rule
WHERE rule.`key` IN ('service.mysql_laragon', 'service.cyberwatch_api')
  AND NOT EXISTS (
    SELECT 1 FROM `rule_versions` AS history
    WHERE history.`rule_id` = rule.`id` AND history.`version` = rule.`version`
  );
