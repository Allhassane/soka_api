/// <reference types="jest" />
const mockPost = jest.fn();
jest.mock('axios', () => ({
  __esModule: true,
  default: { create: () => ({ post: mockPost, get: jest.fn() }) },
}));

import { SMS_SENDER_ID } from 'src/shared/constants/constants';
import { TextoSmsProvider } from 'src/journals/notifications/texto-sms.provider';
import { expediteurUnique } from './expediteur-unique';
import { LetextoSmsProvider } from './providers/letexto-sms.provider';
import { SmspproSmsProvider } from './providers/smspro-sms.provider';

/**
 * **Un seul expéditeur : « SOKA CI »** (2026-09-30).
 *
 * Des SMS partaient encore en « SG-CI », l'ancien sender toujours VALIDÉ sur le compte LeTexto :
 * le code retombait bien sur « SOKA CI », mais un `.env` resté à l'ancienne valeur suffisait à le
 * réintroduire, en silence. Le `.env` ne commande donc plus l'expéditeur.
 */

const config = (env: Record<string, string>) => ({ get: (k: string) => env[k] }) as any;

describe('Expéditeur unique des SMS', () => {
  beforeEach(() => mockPost.mockReset());

  it('vaut « SOKA CI »', () => {
    expect(SMS_SENDER_ID).toBe('SOKA CI');
  });

  it('🚨 ignore un ancien sender du .env, et le dit', () => {
    const logger = { warn: jest.fn() };

    expect(expediteurUnique(config({ LETEXTO_SENDER: 'SG-CI' }), 'LETEXTO_SENDER', logger)).toBe(
      'SOKA CI',
    );
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('SG-CI'));
  });

  it('se tait quand le .env est absent ou déjà juste', () => {
    const logger = { warn: jest.fn() };

    expediteurUnique(config({}), 'LETEXTO_SENDER', logger);
    expediteurUnique(config({ LETEXTO_SENDER: 'SOKA CI' }), 'LETEXTO_SENDER', logger);

    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('🚨 LeTexto (connexion, mot de passe) envoie en « SOKA CI » même si LETEXTO_SENDER=SG-CI', async () => {
    mockPost.mockResolvedValue({ data: { id: 'm1' } });
    const p = new LetextoSmsProvider(
      config({ LETEXTO_API_KEY: 'k', LETEXTO_ENABLED: 'true', LETEXTO_SENDER: 'SG-CI' }),
    );

    await p.send({ to: '0749326623', message: 'x' } as any);

    expect(mockPost).toHaveBeenCalledWith('/messages/send', expect.objectContaining({ from: 'SOKA CI' }));
  });

  it('🚨 SMSPro envoie en « SOKA CI » même si SMSPRO_SENDER_ID=SGBNDCI', async () => {
    mockPost.mockResolvedValue({ data: { status: 'success' } });
    const p = new SmspproSmsProvider(
      config({ SMSPRO_API_TOKEN: 't', SMSPRO_ENABLED: 'true', SMSPRO_SENDER_ID: 'SGBNDCI' }),
    );

    await p.send({ to: '0749326623', message: 'x' } as any);

    expect(mockPost.mock.calls[0][1]).toEqual(expect.objectContaining({ sender_id: 'SOKA CI' }));
  });

  it('🚨 TextO (notifications du Journal) envoie en « SOKA CI » même si TEXTO_SENDER=SG-CI', async () => {
    mockPost.mockResolvedValue({ data: { id: 'm2' } });
    const p = new TextoSmsProvider(
      config({
        TEXTO_ENABLED: 'true',
        TEXTO_BASE_URL: 'https://texto.invalid',
        TEXTO_API_KEY: 'k',
        TEXTO_SENDER: 'SG-CI',
      }),
    );

    await p.send({ to: '0749326623', message: 'x' } as any);

    expect(mockPost.mock.calls[0][1]).toEqual(expect.objectContaining({ from: 'SOKA CI' }));
  });
});
