-- Eine Nachrichtenkennung gilt innerhalb eines Chats. Alte Zeilen ohne
-- Kennung bleiben unverändert. Historische Dubletten behalten ihren Inhalt:
-- Nur die früheste Zeile behält die aktive Kennung, weitere bekommen einen
-- Herkunftsvermerk. So geht beim Einspielen kein abweichender Text verloren.
BEGIN;
LOCK TABLE public.messages IN SHARE ROW EXCLUSIVE MODE;
WITH ranked AS (
  SELECT id, row_number() OVER (
    PARTITION BY chat_id, metadata->>'msgId' ORDER BY created_at, id
  ) AS position
  FROM public.messages WHERE nullif(metadata->>'msgId', '') IS NOT NULL
)
UPDATE public.messages AS m
SET metadata = (m.metadata - 'msgId') || jsonb_build_object('duplicate_msgId', m.metadata->>'msgId')
FROM ranked r WHERE m.id = r.id AND r.position > 1;

CREATE UNIQUE INDEX IF NOT EXISTS messages_chat_msg_id_unique
ON public.messages (chat_id, (metadata->>'msgId'))
WHERE nullif(metadata->>'msgId', '') IS NOT NULL;

-- Lesendes Merkmal für die Schemaprobe aus R1-24; erst nach dem Index angelegt.
CREATE OR REPLACE FUNCTION public.message_identity_ready()
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public
AS $$ SELECT EXISTS (
  SELECT 1 FROM pg_index WHERE indexrelid = 'public.messages_chat_msg_id_unique'::regclass
    AND indisunique AND indisvalid
) $$;
REVOKE ALL ON FUNCTION public.message_identity_ready() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.message_identity_ready() TO service_role;
COMMIT;
