CREATE INDEX `server_metrics_received_at_idx` ON `server_metrics`(`received_at`);

CREATE INDEX `agent_heartbeats_received_at_idx` ON `agent_heartbeats`(`received_at`);

CREATE INDEX `service_checks_received_at_idx` ON `service_checks`(`received_at`);
