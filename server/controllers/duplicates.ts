import type express from 'express';
import { asyncErr, KError } from '../helpers';
import { getAccountDuplicates } from '../lib/duplicates-cache';
import {
    filterIgnoredPairs,
    findIgnoredDuplicates,
    getDuplicatePairScore,
} from '../lib/duplicates-manager';
import { Account, DuplicatesIgnored, Setting, Transaction, User, View } from '../models';
import { DUPLICATE_IGNORE_DIFFERENT_CUSTOM_FIELDS, DUPLICATE_THRESHOLD } from '../shared/settings';
import type { Duplicates } from '../shared/types';
import type { IdentifiedRequest } from './routes';

/**
 * Retrieves the duplicates pairs from a list of account ids. If the list of account ids
 * is omitted, the duplicates pairs of all accounts are returned.
 */
const _getDuplicates = async (userId: number, accountIds?: number[]) => {
    const threshold = await Setting.findOrCreateDefault(userId, DUPLICATE_THRESHOLD);
    const thresholdValue = parseInt(threshold.value, 10);
    const ignoreDuplicatesWithDifferentCustomFields = await Setting.findOrCreateDefaultBooleanValue(
        userId,
        DUPLICATE_IGNORE_DIFFERENT_CUSTOM_FIELDS
    );

    const ignored = await findIgnoredDuplicates(userId, accountIds);

    const allDuplicates: Duplicates = {
        new: [],
        ignored,
    };

    const accounts = accountIds
        ? await Account.findMany(userId, accountIds)
        : await Account.all(userId);

    for (const account of accounts) {
        // The cache contains the pairs before removing the ignored ones, so that ignoring or
        // un-ignoring a pair doesn't require invalidating it.
        const pairs = await getAccountDuplicates(
            userId,
            account.id,
            thresholdValue,
            ignoreDuplicatesWithDifferentCustomFields
        );

        const pairsToIgnore = ignored.find(item => item.accountId === account.id)?.duplicates ?? [];

        const duplicates = filterIgnoredPairs(pairs, pairsToIgnore);

        if (duplicates.length > 0) {
            allDuplicates.new.push({
                accountId: account.id,
                duplicates,
            });
        }
    }

    return allDuplicates;
};

const getAccountViewAccountIds = async (userId: number, viewId: number) => {
    const view = await View.find(userId, viewId);
    if (!view) {
        throw new KError(`unknown view identifier ${viewId}`, 400);
    }

    return view.accounts.map(va => va.accountId);
};

const getCurrencyViewAccountIds = async (userId: number, currencyCode: string) => {
    // The currency might not exist yet and will be created with the default currency so we
    // can't use a method like "findBy"
    const accountIds: number[] = [];
    for (const account of await Account.all(userId)) {
        if ((await account.getCurrency()) === currencyCode) {
            accountIds.push(account.id);
        }
    }
    return accountIds;
};

export async function getDuplicates(req: IdentifiedRequest<any>, res: express.Response) {
    try {
        const { id: userId } = req.user;
        const user = await User.find(userId);

        if (!user) {
            throw new KError('Missing user id', 403);
        }

        const allDuplicates = await _getDuplicates(userId);

        res.status(200).json(allDuplicates);
    } catch (err) {
        asyncErr(res, err, `when retrieving duplicates`);
    }
}

export async function getAccountViewDuplicates(req: IdentifiedRequest<any>, res: express.Response) {
    try {
        const { id: userId } = req.user;
        const user = await User.find(userId);

        if (!user) {
            throw new KError('Missing user id', 403);
        }

        const { viewId } = req.params;

        if (typeof viewId !== 'string') {
            throw new KError('missing view identifier', 400);
        }

        const parsedViewId = parseInt(viewId, 10);
        if (Number.isNaN(parsedViewId)) {
            throw new KError('invalid view identifier', 400);
        }

        const accountIds = await getAccountViewAccountIds(userId, parsedViewId);
        const allDuplicates = await _getDuplicates(userId, accountIds);

        res.status(200).json(allDuplicates);
    } catch (err) {
        asyncErr(res, err, `when retrieving duplicates from a view identifier`);
    }
}

export async function getCurrencyViewDuplicates(
    req: IdentifiedRequest<any>,
    res: express.Response
) {
    try {
        const { id: userId } = req.user;
        const user = await User.find(userId);

        if (!user) {
            throw new KError('Missing user id', 403);
        }

        const { currencyCode } = req.params;

        // ISO 4217 format.
        if (typeof currencyCode !== 'string' || !currencyCode.match(/^[A-Z]{3}$/)) {
            throw new KError('invalid currency view identifier', 400);
        }

        const accountIds = await getCurrencyViewAccountIds(userId, currencyCode);
        const allDuplicates = await _getDuplicates(userId, accountIds);

        res.status(200).json(allDuplicates);
    } catch (err) {
        asyncErr(res, err, `when retrieving duplicates from a currency view identifier`);
    }
}

export async function getIgnoredDuplicates(req: IdentifiedRequest<any>, res: express.Response) {
    try {
        const { id: userId } = req.user;

        const user = await User.find(userId);

        if (!user) {
            throw new KError('Missing user id', 403);
        }

        const ignored = await findIgnoredDuplicates(userId);
        res.status(200).json(ignored);
    } catch (err) {
        asyncErr(res, err, 'when retrieving ignored duplicates');
    }
}

export async function getAccountViewIgnoredDuplicates(
    req: IdentifiedRequest<any>,
    res: express.Response
) {
    try {
        const { id: userId } = req.user;

        const user = await User.find(userId);

        if (!user) {
            throw new KError('Missing user id', 403);
        }

        const { viewId } = req.params;

        if (typeof viewId !== 'string') {
            throw new KError('missing view identifier', 400);
        }

        const parsedViewId = parseInt(viewId, 10);
        if (Number.isNaN(parsedViewId)) {
            throw new KError('invalid view identifier', 400);
        }

        const accountIds = await getAccountViewAccountIds(userId, parsedViewId);
        const ignored = await findIgnoredDuplicates(userId, accountIds);
        res.status(200).json(ignored);
    } catch (err) {
        asyncErr(res, err, 'when retrieving ignored duplicates from a view identifier');
    }
}

export async function getCurrencyViewIgnoredDuplicates(
    req: IdentifiedRequest<any>,
    res: express.Response
) {
    try {
        const { id: userId } = req.user;

        const user = await User.find(userId);

        if (!user) {
            throw new KError('Missing user id', 403);
        }

        const { currencyCode } = req.params;

        // ISO 4217 format.
        if (typeof currencyCode !== 'string' || !currencyCode.match(/^[A-Z]{3}$/)) {
            throw new KError('invalid currency view identifier', 400);
        }

        const accountIds = await getCurrencyViewAccountIds(userId, currencyCode);
        const ignored = await findIgnoredDuplicates(userId, accountIds);
        res.status(200).json(ignored);
    } catch (err) {
        asyncErr(res, err, 'when retrieving ignored duplicates from a currency view identifier');
    }
}

// Reads and validates the pair of transactions referenced in the request's body.
async function extractPairFromRequest(
    userId: number,
    body: any
): Promise<[transaction: Transaction, otherTransaction: Transaction]> {
    const { transactionId, otherTransactionId } = body || {};

    if (typeof transactionId !== 'number' || typeof otherTransactionId !== 'number') {
        throw new KError('missing or invalid transaction ids', 400);
    }

    if (transactionId === otherTransactionId) {
        throw new KError('a transaction cannot be a duplicate of itself', 400);
    }

    // Make sure both transactions exist and belong to the user.
    const pair = [];
    for (const id of [transactionId, otherTransactionId]) {
        const transaction = await Transaction.find(userId, id);
        if (transaction === null) {
            throw new KError(`transaction ${id} not found`, 404);
        }
        pair.push(transaction);
    }

    if (pair[0].accountId !== pair[1].accountId) {
        throw new KError(
            `transaction ${pair[0].id} and ${pair[1].id} don't belong to the same account`,
            400
        );
    }

    return [pair[0], pair[1]];
}

export async function ignoreDuplicate(req: IdentifiedRequest<any>, res: express.Response) {
    try {
        const { id: userId } = req.user;
        const [transaction, otherTransaction] = await extractPairFromRequest(userId, req.body);

        await DuplicatesIgnored.create(userId, transaction.id, otherTransaction.id);

        res.status(201).end();
    } catch (err) {
        asyncErr(res, err, 'when ignoring a pair of duplicates');
    }
}

export async function unignoreDuplicate(req: IdentifiedRequest<any>, res: express.Response) {
    try {
        const { id: userId } = req.user;
        const [transaction, otherTransaction] = await extractPairFromRequest(userId, req.body);

        const deleted = await DuplicatesIgnored.destroy(
            userId,
            transaction.id,
            otherTransaction.id
        );

        let isDuplicate = false;

        if (deleted) {
            // Let the client know whether the pair is detected as a duplicate again, so that it can
            // add it back to the list of duplicates without refetching the whole list.
            const threshold = await Setting.findOrCreateDefault(userId, DUPLICATE_THRESHOLD);
            const ignoreDuplicatesWithDifferentCustomFields =
                await Setting.findOrCreateDefaultBooleanValue(
                    userId,
                    DUPLICATE_IGNORE_DIFFERENT_CUSTOM_FIELDS
                );

            // The threshold setting is in hours, transform it to days.
            const thresholdInDays = Math.round(parseInt(threshold.value, 10) / 24);
            isDuplicate =
                getDuplicatePairScore(
                    transaction,
                    otherTransaction,
                    thresholdInDays,
                    ignoreDuplicatesWithDifferentCustomFields
                ) > 0;
        }

        res.status(200).json({ isDuplicate });
    } catch (err) {
        asyncErr(res, err, 'when unignoring a pair of duplicates');
    }
}
