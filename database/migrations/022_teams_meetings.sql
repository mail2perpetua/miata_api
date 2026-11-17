-- 022 · Online classes can also use Microsoft Teams links.
--
-- meetings.platform is derived from the link by the API (meetingPlatform in src/modules/meetings/meetings.service.js);
-- Teams links (teams.microsoft.com, teams.live.com, …) are stored as 'teams'. Existing rows are unchanged.

ALTER TABLE meetings DROP CONSTRAINT ck_meetings_platform;
ALTER TABLE meetings ADD CONSTRAINT ck_meetings_platform CHECK (platform IN ('google_meet', 'zoom', 'teams'));
