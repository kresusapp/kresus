import assert from 'node:assert';

import { Emailer } from '../../server/lib/emailer';
import { Setting, User } from '../../server/models';
import { EMAIL_RECIPIENT } from '../../shared/settings';

// The emailer used to cache a single recipient address for the whole instance, so a user's
// emails could be sent to another user's address.
describe('Emailer', () => {
    let USER_ID = null;
    let otherUserId = null;
    let previousRecipient = null;
    let initialConfig = null;

    let emailer = null;
    let sentTo = [];

    before(async () => {
        // Load the user from the database, since process.kresus.defaultUser might have been
        // clobbered by another test.
        const users = await User.all();
        assert.ok(users.length, 'user should have been created!');
        USER_ID = users[0].id;
        previousRecipient = (await Setting.findOrCreateDefault(USER_ID, EMAIL_RECIPIENT)).value;

        const otherUser = await User.create({ login: 'emailer-other-user' });
        otherUserId = otherUser.id;

        // Enable emails, without sending anything for real.
        initialConfig = {
            emailFrom: process.kresus.emailFrom,
            emailTransport: process.kresus.emailTransport,
        };
        process.kresus.emailFrom = 'kresus@example.org';
        process.kresus.emailTransport = 'sendmail';

        emailer = new Emailer();
        emailer.transport = {
            sendMail(mailOpts, callback) {
                sentTo.push(mailOpts.to);
                callback(null, { response: 'fake' });
            },
        };
    });

    beforeEach(() => {
        sentTo = [];
    });

    after(async () => {
        Object.assign(process.kresus, initialConfig);
        await Setting.updateByKey(USER_ID, EMAIL_RECIPIENT, previousRecipient);
        await User.destroy(otherUserId);
    });

    const email = { subject: 'Report', content: 'Some financial data' };

    it("should send each user's emails to their own recipient", async () => {
        await Setting.updateByKey(USER_ID, EMAIL_RECIPIENT, 'alice@example.org');
        await Setting.updateByKey(otherUserId, EMAIL_RECIPIENT, 'bob@example.org');

        await emailer.sendToUser(USER_ID, email);
        await emailer.sendToUser(otherUserId, email);
        await emailer.sendToUser(USER_ID, email);

        assert.deepStrictEqual(sentTo, [
            'alice@example.org',
            'bob@example.org',
            'alice@example.org',
        ]);
    });

    it("should not send a user's emails to another user after a recipient change", async () => {
        await Setting.updateByKey(USER_ID, EMAIL_RECIPIENT, 'alice@example.org');
        await Setting.updateByKey(otherUserId, EMAIL_RECIPIENT, 'bob@example.org');
        await emailer.sendToUser(USER_ID, email);

        await Setting.updateByKey(otherUserId, EMAIL_RECIPIENT, 'bob-new@example.org');
        await emailer.sendToUser(USER_ID, email);
        await emailer.sendToUser(otherUserId, email);

        assert.deepStrictEqual(sentTo, [
            'alice@example.org',
            'alice@example.org',
            'bob-new@example.org',
        ]);
    });

    it('should not send anything to a user without recipient', async () => {
        await Setting.updateByKey(USER_ID, EMAIL_RECIPIENT, 'alice@example.org');
        await Setting.updateByKey(otherUserId, EMAIL_RECIPIENT, '');

        await emailer.sendToUser(USER_ID, email);
        await emailer.sendToUser(otherUserId, email);

        assert.deepStrictEqual(sentTo, ['alice@example.org']);
    });
});
