import nodemailer from 'nodemailer';
import type Mail from 'nodemailer/lib/mailer';
import type SendMail from 'nodemailer/lib/sendmail-transport';
import type SMTPTransport from 'nodemailer/lib/smtp-transport';

import { translate as $t, assert, isEmailEnabled, makeLogger } from '../helpers';
import { Setting } from '../models';
import { EMAIL_RECIPIENT } from '../shared/settings';
import { getTranslator } from './translator';

const log = makeLogger('emailer');

interface SendOptions {
    from?: string;
    to?: string;
    subject: string;
    content: string;
    html?: string;
}

// Note: there is a single emailer for the whole instance, shared by all the users. It must not
// keep any per-user state (like a recipient address): see `sendToUser`.
export class Emailer {
    fromEmail: string | null = null;
    transport: Mail | null = null;

    constructor() {
        if (!isEmailEnabled()) {
            log.warn(
                'Email disabled, SMTP not fully configured, or from email address not defined.'
            );
            return;
        }

        this.fromEmail = process.kresus.emailFrom;

        let nodeMailerConfig: SMTPTransport.Options | SendMail.Options = {};
        if (process.kresus.emailTransport === 'smtp') {
            assert(process.kresus.smtpHost !== null, 'smtp host must be defined');
            assert(process.kresus.smtpPort !== null, 'smtp port must be defined');

            nodeMailerConfig = {
                host: process.kresus.smtpHost,
                port: process.kresus.smtpPort,
                secure: process.kresus.smtpForceTLS,
                tls: {
                    rejectUnauthorized: process.kresus.smtpRejectUnauthorizedTLS,
                },
            };

            if (process.kresus.smtpUser !== null && process.kresus.smtpPassword !== null) {
                nodeMailerConfig.auth = {
                    user: process.kresus.smtpUser,
                    pass: process.kresus.smtpPassword,
                };
            }
        } else if (process.kresus.emailTransport === 'sendmail') {
            nodeMailerConfig = {
                sendmail: true,
            };

            if (process.kresus.emailSendmailBin) {
                nodeMailerConfig.path = process.kresus.emailSendmailBin;
            }
        }

        this.transport = nodemailer.createTransport(nodeMailerConfig);
    }

    // Internal method.
    private _send(opts: SendOptions) {
        if (!isEmailEnabled()) {
            log.warn('Trying to send an email although emails are not configured, aborting.');
            return;
        }

        return new Promise((accept, reject) => {
            const mailOpts = {
                from: opts.from,
                to: opts.to,
                subject: opts.subject,
                text: opts.content || '',
                html: opts.html,
            };

            if (!mailOpts.to) {
                log.warn('No destination email defined, aborting.');
                return accept(null);
            }

            log.info(
                'About to send email. Metadata:',
                mailOpts.from,
                mailOpts.to,
                mailOpts.subject
            );

            assert(this.transport !== null, 'transport must have been initialized at this point');
            this.transport.sendMail(mailOpts, (err, info) => {
                if (err) {
                    log.error(err);
                    reject(err);
                    return;
                }
                log.info('Message sent: ', info.response);
                accept(null);
            });
        });
    }

    // Sends an email to the given user, at the recipient address from their own settings. The
    // address is read on every call, so that a user's emails never go to another user.
    async sendToUser(userId: number, opts: Omit<SendOptions, 'to'>) {
        const recipient = (await Setting.findOrCreateDefault(userId, EMAIL_RECIPIENT)).value;
        if (!recipient) {
            log.warn(`No email recipient defined for user ${userId}, not sending email.`);
            return;
        }

        assert(
            this.fromEmail !== null,
            'fromEmail must have been initialized before sending emails'
        );
        opts.from = opts.from || this.fromEmail;
        if (!opts.subject) {
            return log.warn('Emailer.send misuse: subject is required');
        }
        if (!opts.content && !opts.html) {
            return log.warn('Emailer.send misuse: content/html is required');
        }
        await this._send({ ...opts, to: recipient });
    }

    async sendTestEmail(userId: number, recipientEmail: string) {
        const i18n = await getTranslator(userId);
        assert(
            this.fromEmail !== null,
            'fromEmail must have been initialized before sending emails'
        );
        await this._send({
            from: this.fromEmail,
            to: recipientEmail,
            subject: $t(i18n, 'server.email.test_email.subject'),
            content: $t(i18n, 'server.email.test_email.content'),
        });
    }
}

let EMAILER: Emailer | null = null;
function getEmailer(): Emailer | null {
    if (!isEmailEnabled()) {
        return null;
    }
    if (EMAILER === null) {
        EMAILER = new Emailer();
    }
    return EMAILER;
}

export default getEmailer;
