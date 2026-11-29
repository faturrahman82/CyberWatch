/*
  Warnings:

  - A unique constraint covering the columns `[rule_id,episode_key]` on the table `alerts` will be added. If there are existing duplicate values, this will fail.

*/
-- CreateTable
CREATE TABLE `agent_heartbeats` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `agent_id` BIGINT UNSIGNED NOT NULL,
    `event_id` VARCHAR(100) NOT NULL,
    `observed_at` DATETIME(3) NOT NULL,
    `received_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `agent_heartbeats_agent_id_observed_at_idx`(`agent_id`, `observed_at`),
    UNIQUE INDEX `agent_heartbeats_agent_id_event_id_key`(`agent_id`, `event_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `alerts_rule_id_episode_key_key` ON `alerts`(`rule_id`, `episode_key`);

-- AddForeignKey
ALTER TABLE `agent_heartbeats` ADD CONSTRAINT `agent_heartbeats_agent_id_fkey` FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
