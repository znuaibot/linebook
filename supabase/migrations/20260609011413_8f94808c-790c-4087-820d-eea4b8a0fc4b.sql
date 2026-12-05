-- Existing migration is updated to current Supabase ownership rules.
DROP POLICY IF EXISTS "Users can only subscribe to their own notes channel" ON realtime.messages;
CREATE POLICY "Users can only subscribe to their own notes channel"
  ON realtime.messages FOR SELECT TO authenticated
  USING (realtime.topic() = 'notes:' || auth.uid()::text);
