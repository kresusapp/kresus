import assert from 'node:assert';

import { stripUrlPrefix } from '../../server/helpers';

describe('stripUrlPrefix', () => {
    it('when the url prefix is / all the urls should be kept as is', () => {
        assert.strictEqual(stripUrlPrefix('/', '/'), '/');
        assert.strictEqual(stripUrlPrefix('/transactions', '/'), '/transactions');
        assert.strictEqual(stripUrlPrefix('/transactions/anId', '/'), '/transactions/anId');
        assert.strictEqual(stripUrlPrefix('/?x=1', '/'), '/?x=1');
    });

    it('when the url prefix is /apps/kresus, it should be removed from /apps/kresus/* urls', () => {
        assert.strictEqual(stripUrlPrefix('/apps/kresus', '/apps/kresus'), '/');
        assert.strictEqual(stripUrlPrefix('/apps/kresus/', '/apps/kresus'), '/');
        assert.strictEqual(
            stripUrlPrefix('/apps/kresus/transactions', '/apps/kresus'),
            '/transactions'
        );
        assert.strictEqual(
            stripUrlPrefix('/apps/kresus/transactions/anId', '/apps/kresus'),
            '/transactions/anId'
        );
        assert.strictEqual(stripUrlPrefix('/apps/kresus?x=1', '/apps/kresus'), '/?x=1');
        assert.strictEqual(stripUrlPrefix('/apps/kresus/?x=1', '/apps/kresus'), '/?x=1');
    });

    it('when the url prefix is /apps/kresus, other urls should not match', () => {
        assert.strictEqual(stripUrlPrefix('/', '/apps/kresus'), null);
        assert.strictEqual(stripUrlPrefix('/apps', '/apps/kresus'), null);
        assert.strictEqual(stripUrlPrefix('/transactions', '/apps/kresus'), null);
    });

    // The middleware used to only check that the url started with the prefix, without requiring a `/`
    // (or a `?`, or the end of the url) right after it: `/apps/kresusapi/whatever` matched
    // `/apps/kresus` and was rewritten to `/api/whatever`.
    it('should not consider a url only starting with the same characters as the prefix', () => {
        assert.strictEqual(stripUrlPrefix('/apps/kresus-evil/x', '/apps/kresus'), null);
        assert.strictEqual(stripUrlPrefix('/apps/kresusx', '/apps/kresus'), null);
        assert.strictEqual(stripUrlPrefix('/apps/kresusapi/settings', '/apps/kresus'), null);
    });
});
