-- Only installed in disposable consumer stacks. The Core guard must constrain
-- an existing grant without granting access to another user's folder.
create policy fixture_owner on storage.objects for all to authenticated
  using (bucket_id = 'synthetic' and owner_id = auth.uid()::text)
  with check (bucket_id = 'synthetic' and (storage.foldername(name))[1] = auth.uid()::text);
