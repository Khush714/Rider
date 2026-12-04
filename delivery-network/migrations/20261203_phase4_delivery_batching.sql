-- Phase 4: a live assignment may own one or two same-restaurant delivery tasks.
-- The assignment remains a single rider offer/acceptance unit, preserving the
-- one-open-offer and one-active-assignment-per-rider constraints.
BEGIN;

CREATE TABLE IF NOT EXISTS public.delivery_assignment_tasks (
  assignment_id uuid NOT NULL REFERENCES public.delivery_assignments(id) ON DELETE CASCADE,
  task_id uuid NOT NULL REFERENCES public.delivery_tasks(id) ON DELETE CASCADE,
  position integer NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  est_compensation_paise integer,
  CONSTRAINT delivery_assignment_tasks_pair_unique UNIQUE (assignment_id, task_id),
  CONSTRAINT delivery_assignment_tasks_position_chk CHECK (position IN (0, 1))
);
ALTER TABLE public.delivery_assignment_tasks
  ADD COLUMN IF NOT EXISTS est_compensation_paise integer;

CREATE UNIQUE INDEX IF NOT EXISTS delivery_assignment_tasks_active_task_unique
  ON public.delivery_assignment_tasks(task_id) WHERE active;
CREATE INDEX IF NOT EXISTS delivery_assignment_tasks_assignment_idx
  ON public.delivery_assignment_tasks(assignment_id, position);

INSERT INTO public.delivery_assignment_tasks (assignment_id, task_id, position, active)
SELECT id, task_id, 0, status IN ('OFFERED', 'ACCEPTED')
FROM public.delivery_assignments
ON CONFLICT (assignment_id, task_id) DO UPDATE
SET active = EXCLUDED.active;

CREATE OR REPLACE FUNCTION public.savour_validate_assignment_task_member()
RETURNS trigger AS $$
DECLARE
  assignment_status text;
  primary_task_id uuid;
  primary_restaurant text;
  member_restaurant text;
  active_members integer;
BEGIN
  SELECT a.status, a.task_id, primary_task.restaurant_id
    INTO assignment_status, primary_task_id, primary_restaurant
    FROM public.delivery_assignments a
    JOIN public.delivery_tasks primary_task ON primary_task.id = a.task_id
    WHERE a.id = NEW.assignment_id
    FOR UPDATE OF a;

  SELECT restaurant_id INTO member_restaurant
    FROM public.delivery_tasks WHERE id = NEW.task_id;

  IF assignment_status IS NULL OR member_restaurant IS NULL THEN
    RAISE EXCEPTION 'Assignment or task not found' USING ERRCODE = '23503';
  END IF;
  IF NEW.active AND assignment_status NOT IN ('OFFERED', 'ACCEPTED') THEN
    RAISE EXCEPTION 'Only live assignments may own active tasks' USING ERRCODE = '23514';
  END IF;
  IF member_restaurant <> primary_restaurant THEN
    RAISE EXCEPTION 'Batched deliveries must share a restaurant' USING ERRCODE = '23514';
  END IF;
  IF (NEW.task_id = primary_task_id AND NEW.position <> 0)
    OR (NEW.task_id <> primary_task_id AND NEW.position <> 1) THEN
    RAISE EXCEPTION 'Assignment task positions must be primary 0 and secondary 1' USING ERRCODE = '23514';
  END IF;

  IF NEW.active THEN
    SELECT count(*) INTO active_members
      FROM public.delivery_assignment_tasks
      WHERE assignment_id = NEW.assignment_id
        AND active
        AND task_id <> NEW.task_id;
    IF active_members >= 2 THEN
      RAISE EXCEPTION 'A delivery batch may contain at most two tasks' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS delivery_assignment_tasks_validate ON public.delivery_assignment_tasks;
CREATE TRIGGER delivery_assignment_tasks_validate
  BEFORE INSERT OR UPDATE OF assignment_id, task_id, active
  ON public.delivery_assignment_tasks
  FOR EACH ROW EXECUTE FUNCTION public.savour_validate_assignment_task_member();

CREATE OR REPLACE FUNCTION public.savour_sync_assignment_task_members()
RETURNS trigger AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    UPDATE public.delivery_assignment_tasks
      SET active = NEW.status IN ('OFFERED', 'ACCEPTED')
      WHERE assignment_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS delivery_assignment_tasks_status_sync ON public.delivery_assignments;
CREATE TRIGGER delivery_assignment_tasks_status_sync
  AFTER UPDATE OF status ON public.delivery_assignments
  FOR EACH ROW EXECUTE FUNCTION public.savour_sync_assignment_task_members();

CREATE OR REPLACE FUNCTION public.savour_create_primary_assignment_task()
RETURNS trigger AS $$
BEGIN
  INSERT INTO public.delivery_assignment_tasks (assignment_id, task_id, position, active)
  VALUES (NEW.id, NEW.task_id, 0, NEW.status IN ('OFFERED', 'ACCEPTED'))
  ON CONFLICT (assignment_id, task_id) DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS delivery_assignment_primary_task ON public.delivery_assignments;
CREATE TRIGGER delivery_assignment_primary_task
  AFTER INSERT ON public.delivery_assignments
  FOR EACH ROW EXECUTE FUNCTION public.savour_create_primary_assignment_task();

COMMIT;
