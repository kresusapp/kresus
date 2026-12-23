import {
    Column,
    Entity,
    JoinColumn,
    ManyToOne,
    PrimaryGeneratedColumn,
    type Repository,
    Unique,
} from 'typeorm';
import { unwrap } from '../../helpers';
import { getRepository } from '..';
import { ForceNumericColumn } from '../helpers';
import Category from './categories';
import User from './users';
import View from './views';

@Entity('budget')
@Unique(['userId', 'viewId', 'year', 'month', 'categoryId'])
export default class Budget {
    private static REPO: Repository<Budget> | null = null;

    private static repo(): Repository<Budget> {
        if (Budget.REPO === null) {
            Budget.REPO = getRepository(Budget);
        }
        return Budget.REPO;
    }

    @PrimaryGeneratedColumn()
    id!: number;

    @ManyToOne(() => User, {
        cascade: true,
        onDelete: 'CASCADE',
        nullable: false,
    })
    @JoinColumn()
    user!: User;

    @Column('integer')
    userId!: number;

    // Internal view id, to which the transaction is attached
    @ManyToOne(() => View, {
        cascade: true,
        onDelete: 'CASCADE',
        nullable: false,
    })
    @JoinColumn()
    view!: View;

    @Column('integer')
    viewId!: number;

    @ManyToOne(() => Category, {
        cascade: true,
        onDelete: 'CASCADE',
        nullable: false,
    })
    @JoinColumn()
    category!: Category;

    @Column('integer')
    categoryId!: number;

    // Threshold used in the budget section, defined by the user.
    @Column('numeric', { nullable: true, transformer: new ForceNumericColumn() })
    threshold: number | null = null;

    // Year.
    @Column('int')
    year!: number;

    // Month.
    @Column('int')
    month!: number;

    // Static methods.
    static async all(userId: number): Promise<Budget[]> {
        return await Budget.repo().findBy({ userId });
    }

    // Doesn't insert anything in db, only creates a new instance and normalizes its fields.
    static cast(args: Partial<Budget>): Budget {
        return Budget.repo().create(args);
    }

    static async create(userId: number, attributes: Partial<Budget>): Promise<Budget> {
        const entity = Budget.repo().create({ ...attributes, id: undefined, userId });
        return await Budget.repo().save(entity);
    }

    static async destroy(userId: number, budgetId: number): Promise<void> {
        await Budget.repo().delete({ id: budgetId, userId });
    }

    static async byCategory(userId: number, viewId: number, categoryId: number): Promise<Budget[]> {
        return await Budget.repo().findBy({ userId, viewId, categoryId });
    }

    static async byYearAndMonth(
        userId: number,
        viewId: number,
        year: number,
        month: number
    ): Promise<Budget[]> {
        return await Budget.repo().findBy({ userId, viewId, year, month });
    }

    static async byCategoryAndYearAndMonth(
        userId: number,
        viewId: number,
        categoryId: number,
        year: number,
        month: number
    ): Promise<Budget | null> {
        return await Budget.repo().findOne({
            where: { userId, viewId, categoryId, year, month },
        });
    }

    static async findAndUpdate(
        userId: number,
        viewId: number,
        categoryId: number,
        year: number,
        month: number,
        threshold: number
    ): Promise<Budget> {
        const budget = await Budget.byCategoryAndYearAndMonth(
            userId,
            viewId,
            categoryId,
            year,
            month
        );
        if (budget === null) {
            throw new Error('budget not found');
        }
        return await Budget.update(userId, budget.id, { threshold });
    }

    static async replaceForCategory(
        userId: number,
        deletedCategoryId: number,
        replacementCategoryId: number
    ): Promise<void> {
        const budgets = await Budget.repo().findBy({
            userId,
            categoryId: deletedCategoryId,
        });
        for (const budget of budgets) {
            const replacementCategoryBudget = await Budget.byCategoryAndYearAndMonth(
                userId,
                budget.viewId,
                replacementCategoryId,
                budget.year,
                budget.month
            );

            // If there is no budget for the existing replacement category, don't actually delete
            // the current budget, just update its category with the new one.
            if (!replacementCategoryBudget) {
                await Budget.update(userId, budget.id, {
                    categoryId: replacementCategoryId,
                });
                // Do not delete the budget we just updated.
                continue;
            }

            if (!replacementCategoryBudget.threshold && budget.threshold) {
                // If there is an existing budget without threshold, use the current threshold.
                await Budget.update(userId, replacementCategoryBudget.id, {
                    threshold: budget.threshold,
                });
            }

            // No need to destroy the budget for the previous category otherwise: it will be done
            // in cascade on category deletion.
        }
    }

    static async destroyAll(userId: number): Promise<void> {
        await Budget.repo().delete({ userId });
    }

    static async find(userId: number, budgetId: number): Promise<Budget | null> {
        return await Budget.repo().findOne({ where: { id: budgetId, userId } });
    }

    static async exists(userId: number, budgetId: number): Promise<boolean> {
        const found = await Budget.find(userId, budgetId);
        return !!found;
    }

    static async update(
        userId: number,
        budgetId: number,
        fields: Partial<Budget>
    ): Promise<Budget> {
        await Budget.repo().update({ userId, id: budgetId }, fields);
        return unwrap(await Budget.find(userId, budgetId));
    }
}
