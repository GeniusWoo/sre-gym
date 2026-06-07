package repo

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

type Experiment struct {
	ID              string
	DrillID         string
	TargetNamespace string
	FaultType       string
	CRKind          string
	CRName          string
	Selector        []byte
	FaultParams     []byte
	Phase           string
	AffectedPods    int
	DurationSeconds int
	RequestedBy     string
	StartedAt       time.Time
	EndsAt          time.Time
	RecoveredAt     *time.Time
	RejectReason    string
	CreatedAt       time.Time
}

type ExperimentRepo struct {
	pool *pgxpool.Pool
}

func New(pool *pgxpool.Pool) *ExperimentRepo {
	return &ExperimentRepo{pool: pool}
}

func (r *ExperimentRepo) Create(ctx context.Context, exp *Experiment) error {
	_, err := r.pool.Exec(ctx, `
		INSERT INTO chaos_experiments (id, drill_id, target_namespace, fault_type, cr_kind, cr_name,
			selector, fault_params, phase, affected_pods, duration_seconds, requested_by, started_at, ends_at, reject_reason)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
		exp.ID, exp.DrillID, exp.TargetNamespace, exp.FaultType, exp.CRKind, exp.CRName,
		exp.Selector, exp.FaultParams, exp.Phase, exp.AffectedPods, exp.DurationSeconds,
		exp.RequestedBy, exp.StartedAt, exp.EndsAt, exp.RejectReason,
	)
	return err
}

func (r *ExperimentRepo) UpdatePhase(ctx context.Context, id string, phase string) error {
	_, err := r.pool.Exec(ctx, `UPDATE chaos_experiments SET phase = $1 WHERE id = $2`, phase, id)
	return err
}

func (r *ExperimentRepo) MarkFinished(ctx context.Context, id string) error {
	_, err := r.pool.Exec(ctx, `UPDATE chaos_experiments SET phase = 'Finished', recovered_at = now() WHERE id = $1`, id)
	return err
}

func (r *ExperimentRepo) GetByID(ctx context.Context, id string) (*Experiment, error) {
	exp := &Experiment{}
	err := r.pool.QueryRow(ctx, `
		SELECT id, drill_id, target_namespace, fault_type, cr_kind, cr_name,
			phase, affected_pods, duration_seconds, requested_by, started_at, ends_at, recovered_at
		FROM chaos_experiments WHERE id = $1`, id).Scan(
		&exp.ID, &exp.DrillID, &exp.TargetNamespace, &exp.FaultType, &exp.CRKind, &exp.CRName,
		&exp.Phase, &exp.AffectedPods, &exp.DurationSeconds, &exp.RequestedBy,
		&exp.StartedAt, &exp.EndsAt, &exp.RecoveredAt,
	)
	if err != nil {
		return nil, err
	}
	return exp, nil
}

func (r *ExperimentRepo) ListByDrill(ctx context.Context, drillID string, phaseFilter string) ([]*Experiment, error) {
	query := `SELECT id, drill_id, target_namespace, fault_type, cr_kind, cr_name,
		phase, affected_pods, duration_seconds, started_at, ends_at
		FROM chaos_experiments WHERE drill_id = $1`
	args := []interface{}{drillID}
	if phaseFilter != "" {
		query += " AND phase = $2"
		args = append(args, phaseFilter)
	}
	query += " ORDER BY started_at DESC"

	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var exps []*Experiment
	for rows.Next() {
		exp := &Experiment{}
		if err := rows.Scan(&exp.ID, &exp.DrillID, &exp.TargetNamespace, &exp.FaultType,
			&exp.CRKind, &exp.CRName, &exp.Phase, &exp.AffectedPods, &exp.DurationSeconds,
			&exp.StartedAt, &exp.EndsAt); err != nil {
			return nil, err
		}
		exps = append(exps, exp)
	}
	return exps, nil
}

func (r *ExperimentRepo) CountActive(ctx context.Context, namespace string) (int, error) {
	var count int
	err := r.pool.QueryRow(ctx, `
		SELECT COUNT(*) FROM chaos_experiments
		WHERE target_namespace = $1 AND phase IN ('Injecting', 'Running')`, namespace).Scan(&count)
	return count, err
}

func (r *ExperimentRepo) FindRunningOlderThan(ctx context.Context, maxAgeSeconds int) ([]*Experiment, error) {
	rows, err := r.pool.Query(ctx, `
		SELECT id, target_namespace, cr_kind, cr_name
		FROM chaos_experiments
		WHERE phase IN ('Injecting', 'Running')
		AND started_at < now() - interval '1 second' * $1`, maxAgeSeconds)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var exps []*Experiment
	for rows.Next() {
		exp := &Experiment{}
		if err := rows.Scan(&exp.ID, &exp.TargetNamespace, &exp.CRKind, &exp.CRName); err != nil {
			return nil, err
		}
		exps = append(exps, exp)
	}
	return exps, nil
}

func (r *ExperimentRepo) FindActiveByDrill(ctx context.Context, drillID string) ([]*Experiment, error) {
	rows, err := r.pool.Query(ctx, `
		SELECT id, target_namespace, cr_kind, cr_name
		FROM chaos_experiments
		WHERE drill_id = $1 AND phase IN ('Injecting', 'Running')`, drillID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var exps []*Experiment
	for rows.Next() {
		exp := &Experiment{}
		if err := rows.Scan(&exp.ID, &exp.TargetNamespace, &exp.CRKind, &exp.CRName); err != nil {
			return nil, err
		}
		exps = append(exps, exp)
	}
	return exps, nil
}
