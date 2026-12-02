ALTER TABLE `traffic_windows`
    ADD COLUMN `website` VARCHAR(253) NOT NULL DEFAULT '',
    ADD UNIQUE INDEX `traffic_windows_asset_id_website_window_start_key` (`asset_id`, `website`, `window_start`);
ALTER TABLE `traffic_windows` DROP INDEX `traffic_windows_asset_id_window_start_key`;
