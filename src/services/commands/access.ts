import type { AuditEntry } from '../../domain/audit';
import { requireRule } from '../../domain/errors';
import type { Group, UserRole } from '../../domain/models';
import { addAuditEntry } from '../../lib/audit';
import { can, isUserRole, type Action, type Entity } from '../../lib/permissions';

export interface CommandActor {
  id: string;
  username: string;
  role: UserRole;
  teacherId?: string;
  mustChangePassword?: boolean;
}
export type Actor = CommandActor | null | undefined;

export function requirePermission(actor: Actor, entity: Entity, action: Action): asserts actor is CommandActor {
  requireRule(!actor?.mustChangePassword, 'يجب تغيير كلمة المرور أولاً');
  requireRule(actor?.id && can(actor.role, entity, action), 'ليس لديك صلاحية لتنفيذ هذه العملية');
}

/**
 * actor الجلسة المحلية الحالية من sessionStorage — واجهة قراءة بس لخدمات
 * ما بيوصلهاش actor صريح من الواجهة (إعدادات/مواد/تقارير عبر AppContext).
 * نفس مصدر AuthContext، فالفحص في الخدمة بيطابق اللي الواجهة شايفاه.
 */
export function currentSessionActor(): CommandActor | null {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem('educenter_session');
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CommandActor>;
    if (typeof parsed.id !== 'string' || !parsed.id || !isUserRole(parsed.role)) return null;
    return {
      id: parsed.id,
      username: typeof parsed.username === 'string' ? parsed.username : '',
      role: parsed.role,
      teacherId: typeof parsed.teacherId === 'string' ? parsed.teacherId : undefined,
      mustChangePassword:
        Boolean(parsed.mustChangePassword) || sessionStorage.getItem('educenter_must_change_pw') === 'true',
    };
  } catch {
    return null;
  }
}

/** actor صريح لو اتمرر، وإلا actor الجلسة المحلية */
export function resolveActor(actor?: Actor): CommandActor | null {
  return actor ?? currentSessionActor();
}

/**
 * فرض صلاحية في خدمة قد لا تستلم actor من الواجهة: بيتحقق من actor
 * الممرر أو جلسة الدخول المحلية، ويرفض لو مفيش دخول أصلاً.
 */
export function requireSessionPermission(actor: Actor, entity: Entity, action: Action): CommandActor {
  const resolved = resolveActor(actor);
  requirePermission(resolved, entity, action);
  return resolved;
}

export function requireGroupAccess(actor: CommandActor, group: Group): void {
  requireRule(
    actor.role !== 'teacher' || (!!actor.teacherId && group.teacherId === actor.teacherId),
    'ليس لديك صلاحية لهذه المجموعة',
  );
}

export function commandAudit(
  actor: CommandActor,
  entry: Omit<AuditEntry, 'id' | 'timestamp' | 'userId' | 'username'>,
): void {
  try {
    addAuditEntry({ ...entry, userId: actor.id, username: actor.username });
  } catch (error) {
    console.error('Command audit failed after commit:', error);
  }
}
