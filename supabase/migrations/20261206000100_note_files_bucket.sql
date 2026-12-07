-- Private bucket for general file transfer (images keep using note-images).
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('note-files', 'note-files', false, 52428800)
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = 52428800;

-- note-images: 50 MiB cap, raster formats only (SVG can carry script), stay private.
UPDATE storage.buckets
SET public = false,
    file_size_limit = 52428800,
    allowed_mime_types = ARRAY['image/png','image/jpeg','image/gif','image/webp','image/bmp','image/avif']
WHERE id = 'note-images';

-- note-files: same per-user folder ownership as note-images.
DROP POLICY IF EXISTS "Users can view their own note files" ON storage.objects;
CREATE POLICY "Users can view their own note files"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (bucket_id = 'note-files' AND auth.uid()::text = (storage.foldername(name))[1]);

DROP POLICY IF EXISTS "Users can upload their own note files" ON storage.objects;
CREATE POLICY "Users can upload their own note files"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (bucket_id = 'note-files' AND auth.uid()::text = (storage.foldername(name))[1]);

DROP POLICY IF EXISTS "Users can update their own note files" ON storage.objects;
CREATE POLICY "Users can update their own note files"
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (bucket_id = 'note-files' AND auth.uid()::text = (storage.foldername(name))[1])
  WITH CHECK (bucket_id = 'note-files' AND auth.uid()::text = (storage.foldername(name))[1]);

DROP POLICY IF EXISTS "Users can delete their own note files" ON storage.objects;
CREATE POLICY "Users can delete their own note files"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (bucket_id = 'note-files' AND auth.uid()::text = (storage.foldername(name))[1]);

-- note-images: the original UPDATE policy had no WITH CHECK, so an owner could move an object into another user's folder.
DROP POLICY IF EXISTS "Users can update their own note images" ON storage.objects;
CREATE POLICY "Users can update their own note images"
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (bucket_id = 'note-images' AND auth.uid()::text = (storage.foldername(name))[1])
  WITH CHECK (bucket_id = 'note-images' AND auth.uid()::text = (storage.foldername(name))[1]);
