-- Migration: Add audio URL fields to IVR system
-- Adds support for pre-recorded audio playback instead of text-to-speech

-- Add audio URL fields to facilities
ALTER TABLE facilities 
ADD COLUMN welcome_audio_url TEXT,
ADD COLUMN invalid_option_audio_url TEXT DEFAULT 'https://your-bucket.s3.amazonaws.com/audio/invalid-option.mp3';

-- Add audio URL field to facility_ivr_options
ALTER TABLE facility_ivr_options
ADD COLUMN audio_url TEXT;

-- Add comment documentation
COMMENT ON COLUMN facilities.welcome_audio_url IS 'URL to pre-recorded welcome message (e.g., "Welcome to [facility]")';
COMMENT ON COLUMN facilities.invalid_option_audio_url IS 'URL to invalid option message (default: generic fallback)';
COMMENT ON COLUMN facility_ivr_options.audio_url IS 'URL to pre-recorded option audio (e.g., "Press 1 for placement")';

-- Update the example seed data with audio URLs
-- Example: Uncomment and customize with your actual S3/CDN URLs
/*
UPDATE facilities
SET 
  welcome_audio_url = 'https://your-bucket.s3.amazonaws.com/audio/welcome-test-home.mp3',
  invalid_option_audio_url = 'https://your-bucket.s3.amazonaws.com/audio/invalid-option.mp3'
WHERE telnyx_number = '+19165551234';

UPDATE facility_ivr_options
SET audio_url = 'https://your-bucket.s3.amazonaws.com/audio/placement-dept.mp3'
WHERE facility_id = (SELECT id FROM facilities WHERE telnyx_number = '+19165551234') AND digit = '1';

UPDATE facility_ivr_options
SET audio_url = 'https://your-bucket.s3.amazonaws.com/audio/care-home.mp3'
WHERE facility_id = (SELECT id FROM facilities WHERE telnyx_number = '+19165551234') AND digit = '2';

UPDATE facility_ivr_options
SET audio_url = 'https://your-bucket.s3.amazonaws.com/audio/admin.mp3'
WHERE facility_id = (SELECT id FROM facilities WHERE telnyx_number = '+19165551234') AND digit = '3';
*/