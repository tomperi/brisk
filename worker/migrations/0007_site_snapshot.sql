-- The picture the dashboard gallery shows for a site, as
-- `<deploy>-<random>-<width>x<height>`: the name of an image under
-- snapshots/<site>/. NULL = none taken yet.
ALTER TABLE sites ADD COLUMN snapshot TEXT;
