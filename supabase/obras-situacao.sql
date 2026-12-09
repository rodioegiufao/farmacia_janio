-- Situação da obra (Gestão)
-- Rode uma vez no SQL Editor do Supabase. Pode rodar de novo sem problema.
-- Todas as obras começam como "em_andamento"; a classificação é feita depois
-- pela aba Gestão (botão "Revisar classificação").

alter table public.obras
  add column if not exists situacao text not null default 'em_andamento';

alter table public.obras
  drop constraint if exists obras_situacao_check;

alter table public.obras
  add constraint obras_situacao_check
  check (situacao in ('em_andamento', 'aguardando_cliente', 'pausada', 'entregue', 'encerrada'));

-- Preenchida quando alguém confirma a situação. Enquanto estiver vazia, a Gestão
-- sugere a classificação da obra em vez de confiar no valor padrão.
alter table public.obras
  add column if not exists situacao_atualizada_em timestamptz;

create index if not exists obras_situacao_idx on public.obras (situacao);
