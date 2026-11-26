export const REDIS_HEALTH_PROBE = Symbol('REDIS_HEALTH_PROBE');

export interface HealthProbe {
  ping(): Promise<boolean>;
}
