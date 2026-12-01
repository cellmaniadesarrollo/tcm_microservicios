import { DataSource, EntityManager } from 'typeorm';
import { UserEmployeeCache } from '../entities/user_employee_cache.entity';

export async function creatorFields(db: DataSource | EntityManager, userId: string) {
  const u = await db.getRepository(UserEmployeeCache).findOne({
    where: { id: userId },
    select: { id: true, first_name: true, last_name: true, username: true },
  });
  const name = u ? `${u.first_name ?? ''} ${u.last_name ?? ''}`.trim() || u.username : null;
  return { createdById: userId, createdByName: name?.slice(0, 150) ?? null };
}