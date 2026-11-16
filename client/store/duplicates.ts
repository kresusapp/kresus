import { createAsyncThunk, createSlice } from '@reduxjs/toolkit';
import type { DuplicatesByAccount } from '../../shared/types';
import { assertDefined } from '../helpers';
import * as backend from './backend';
import { deleteAccount, deleteTransaction, mergeTransactions } from './banks';
import { enableDemo, importInstance } from './global';

export interface DuplicatesState {
    items: DuplicatesByAccount;
    ignoredItems: DuplicatesByAccount;

    // Duplicates are lazy-loaded to speed-up the initial /all request: we need to track whether
    // they are loaded yet.
    isLoaded: boolean;

    // Duplicates are only fetched for the current view.
    viewId: string | null;
}

export const updateDuplicatesList = createAsyncThunk('duplicates/list', async (viewId: string) => {
    // We don't have the full view, only its identifier as a string but we can deduce the type from it.
    const viewType = viewId.match(/^[A-Z]{3}$/) ? 'currency' : 'account';
    const dups = await backend.fetchViewDuplicates(viewType, viewId);
    return dups;
});

export const reloadDuplicatesList = createAsyncThunk(
    'duplicates/reload',
    async (_params: undefined, { dispatch, getState }) => {
        const { viewId } = (getState() as { duplicates: DuplicatesState }).duplicates;
        if (viewId !== null) {
            await dispatch(updateDuplicatesList(viewId));
        }
    }
);

export const ignoreDuplicate = createAsyncThunk(
    'duplicates/ignore',
    async (params: { accountId: number; transactionId: number; otherTransactionId: number }) => {
        await backend.ignoreDuplicate(params.transactionId, params.otherTransactionId);
        return params;
    }
);

export const unignoreDuplicate = createAsyncThunk(
    'duplicates/unignore',
    async (params: { accountId: number; transactionId: number; otherTransactionId: number }) => {
        // The server tells us whether the pair is detected as a duplicate again, so that it can
        // be put back in the duplicates list without refetching the whole list.
        const { isDuplicate } = await backend.unignoreDuplicate(
            params.transactionId,
            params.otherTransactionId
        );
        return { ...params, isDuplicate };
    }
);

function isSamePair(pair: [number, number], first: number, second: number): boolean {
    return (pair[0] === first && pair[1] === second) || (pair[0] === second && pair[1] === first);
}

function removePair(list: DuplicatesByAccount, first: number, second: number): void {
    for (const item of list) {
        item.duplicates = item.duplicates.filter(pair => !isSamePair(pair, first, second));
    }
}

function addPair(
    list: DuplicatesByAccount,
    accountId: number,
    first: number,
    second: number
): void {
    const forAccount = list.find(item => item.accountId === accountId);
    if (forAccount) {
        forAccount.duplicates.push([first, second]);
    } else {
        list.push({ accountId, duplicates: [[first, second]] });
    }
}

function removePairsWithTransaction(state: DuplicatesState, transactionId: number): void {
    const keepPairsWithoutTransaction = (item: DuplicatesByAccount[number]) => {
        item.duplicates = item.duplicates.filter(
            pair => pair[0] !== transactionId && pair[1] !== transactionId
        );
    };

    for (const item of state.items) {
        keepPairsWithoutTransaction(item);
    }

    for (const item of state.ignoredItems) {
        keepPairsWithoutTransaction(item);
    }
}

const initialState: DuplicatesState = {
    items: [],
    ignoredItems: [],
    isLoaded: false,
    viewId: null,
};

const duplicatesSlice = createSlice({
    name: 'duplicates',
    initialState,
    reducers: {},
    extraReducers: builder => {
        builder
            .addCase(updateDuplicatesList.pending, (state, action) => {
                const viewId = action.meta.arg;
                if (state.viewId !== viewId) {
                    // Cleanup old items.
                    state.items = [];
                    state.ignoredItems = [];
                    state.viewId = viewId;
                }
                state.isLoaded = false;
            })
            .addCase(updateDuplicatesList.fulfilled, (state, action) => {
                // The view probably has changed meanwhile, ignore the action.
                if (action.meta.arg !== state.viewId) {
                    return;
                }
                state.items = action.payload.new;
                state.ignoredItems = action.payload.ignored;
                state.isLoaded = true;
            })
            .addCase(updateDuplicatesList.rejected, (state, action) => {
                // The view probably has changed meanwhile, ignore the action.
                if (action.meta.arg !== state.viewId) {
                    return;
                }
                // Stop the loading indicators: keep whatever pairs we already had (none if the
                // view just changed, since `pending` cleared them).
                state.isLoaded = true;
            })
            // After an import or a demo mode toggle, the known pairs refer to transactions which
            // don't exist anymore: forget them and wait for the new ones, which the duplicates
            // middleware is fetching for the same view.
            .addCase(importInstance.fulfilled, state => ({
                ...initialState,
                viewId: state.viewId,
            }))
            .addCase(enableDemo.fulfilled, state => ({
                ...initialState,
                viewId: state.viewId,
            }))
            .addCase(ignoreDuplicate.fulfilled, (state, action) => {
                const { accountId, transactionId, otherTransactionId } = action.payload;

                // Move the pair from the detected duplicates to the ignored ones.
                removePair(state.items, transactionId, otherTransactionId);
                addPair(state.ignoredItems, accountId, transactionId, otherTransactionId);
            })
            .addCase(unignoreDuplicate.fulfilled, (state, action) => {
                const { accountId, transactionId, otherTransactionId, isDuplicate } =
                    action.payload;

                removePair(state.ignoredItems, transactionId, otherTransactionId);

                // The pair might not be considered a duplicate anymore, e.g. if the threshold
                // was lowered or one of the transactions was edited since it was ignored.
                if (isDuplicate) {
                    addPair(state.items, accountId, transactionId, otherTransactionId);
                }
            })
            .addCase(deleteTransaction.fulfilled, (state, action) => {
                const deleted = action.payload;
                assertDefined(deleted);

                removePairsWithTransaction(state, deleted.transactionId);
            })
            .addCase(mergeTransactions.fulfilled, (state, action) => {
                const { toRemove } = action.payload;
                assertDefined(toRemove);

                removePairsWithTransaction(state, toRemove.id);
            })
            .addCase(deleteAccount.fulfilled, (state, action) => {
                const accountId = action.payload;
                state.items = state.items.filter(item => item.accountId !== accountId);
                state.ignoredItems = state.ignoredItems.filter(
                    item => item.accountId !== accountId
                );
            });
    },
});

export const name = duplicatesSlice.name;

export const actions = duplicatesSlice.actions;

export const reducer = duplicatesSlice.reducer;

// Getters
export function byAccountId(state: DuplicatesState, accountId: number): DuplicatesByAccount {
    return state.items.filter(itm => itm.accountId === accountId);
}

export function ignoredByAccountId(state: DuplicatesState, accountId: number): DuplicatesByAccount {
    return state.ignoredItems.filter(itm => itm.accountId === accountId);
}

export function isLoaded(state: DuplicatesState): boolean {
    return state.isLoaded;
}
