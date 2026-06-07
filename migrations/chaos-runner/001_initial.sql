CREATE TABLE IF NOT EXISTS chaos_experiments (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    drill_id         VARCHAR(64)  NOT NULL,
    target_namespace VARCHAR(128) NOT NULL,
    fault_type       VARCHAR(32)  NOT NULL,
    cr_kind          VARCHAR(32)  NOT NULL,
    cr_name          VARCHAR(128) NOT NULL,
    selector         JSONB        NOT NULL,
    fault_params     JSONB        NOT NULL,
    phase            VARCHAR(16)  NOT NULL,
    affected_pods    INTEGER      DEFAULT 0,
    duration_seconds INTEGER      NOT NULL,
    requested_by     VARCHAR(128),
    started_at       TIMESTAMPTZ  DEFAULT now(),
    ends_at          TIMESTAMPTZ,
    recovered_at     TIMESTAMPTZ,
    reject_reason    TEXT,
    created_at       TIMESTAMPTZ  DEFAULT now()
);

CREATE INDEX idx_chaos_drill    ON chaos_experiments(drill_id);
CREATE INDEX idx_chaos_ns_phase ON chaos_experiments(target_namespace, phase);
