INSERT INTO app_settings (key, value) VALUES ('active_palette', 'biru')
ON CONFLICT (key) DO NOTHING;
