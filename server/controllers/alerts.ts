import type express from 'express';
import { asyncErr, KError } from '../helpers';
import { Account, Alert } from '../models';
import { checkAlert, hasForbiddenField } from '../shared/validators';

import type { IdentifiedRequest, PreloadedRequest } from './routes';

export async function loadAlert(
    req: IdentifiedRequest<Alert>,
    res: express.Response,
    nextHandler: () => void,
    alertId: number
) {
    try {
        const { id: userId } = req.user;
        const alert = await Alert.find(userId, alertId);
        if (!alert) {
            throw new KError('bank alert not found', 404);
        }
        req.preloaded = req.preloaded || {};
        req.preloaded.alert = alert;
        nextHandler();
    } catch (err) {
        asyncErr(res, err, 'when preloading alert');
    }
}

export async function create(req: IdentifiedRequest<any>, res: express.Response) {
    try {
        const { id: userId } = req.user;

        const newAlert = req.body;
        if (
            !newAlert ||
            typeof newAlert.accountId !== 'number' ||
            typeof newAlert.type !== 'string'
        ) {
            throw new KError('missing parameters', 400);
        }

        const validationError = checkAlert(newAlert);
        if (validationError) {
            throw new KError(validationError, 400);
        }

        const account = await Account.find(userId, newAlert.accountId);
        if (!account) {
            throw new KError('bank account not found', 404);
        }

        const alert = await Alert.create(userId, newAlert);
        res.status(201).json(alert);
    } catch (err) {
        asyncErr(res, err, 'when creating an alert');
    }
}

export async function destroy(req: PreloadedRequest<Alert>, res: express.Response) {
    try {
        const { id: userId } = req.user;

        await Alert.destroy(userId, req.preloaded.alert.id);
        res.status(204).end();
    } catch (err) {
        asyncErr(res, err, 'when deleting a bank alert');
    }
}

export async function update(req: PreloadedRequest<Alert>, res: express.Response) {
    try {
        const { id: userId } = req.user;
        const { alert } = req.preloaded;
        const fields = req.body;

        if (typeof fields.type !== 'undefined') {
            throw new KError("can't update an alert type", 400);
        }

        // Only these fields can be updated: changing the user or the account of an alert would
        // allow moving it to another user's data.
        const error = hasForbiddenField(fields, ['frequency', 'limit', 'order']);
        if (error) {
            throw new KError(error, 400);
        }

        const validationError = checkAlert(Object.assign({}, alert, fields));
        if (validationError) {
            throw new KError(validationError, 400);
        }

        const newAlert = await Alert.update(userId, alert.id, fields);
        res.status(200).json(newAlert);
    } catch (err) {
        asyncErr(res, err, 'when updating a bank alert');
    }
}
