import * as Joi from 'joi';
import { AppEnv } from '../shared/enums/app-env.enum';
import {
  SMS_DEFAULT_ACTIVE_PROVIDER,
  SMS_DEFAULT_BROADCAST_ENABLED,
  SMS_PROVIDER_NAMES,
} from '../sms/sms.constants';

export const envValidationSchema = Joi.object({
  APP_ENV: Joi.string()
    .valid(...Object.values(AppEnv))
    .default(AppEnv.DEVELOPMENT),

  APP_PORT: Joi.number().default(3000),
  APP_HOST: Joi.string().default('localhost'),

  JWT_SECRET: Joi.string().required(),
  JWT_EXPIRES_IN: Joi.string().default('3600s'),

  DB_HOST: Joi.string().required(),
  DB_PORT: Joi.number().required(),
  DB_USER: Joi.string().required(),
  DB_PASSWORD: Joi.string().allow('').optional(),
  // Vide = rapport public desactive (cf. AppConfigService.rapportPublicKey).
  RAPPORT_PUBLIC_KEY: Joi.string().allow('').optional(),
  //DB_PASSWORD: Joi.string().required(),
  DB_NAME: Joi.string().required(),

  // --- SOKA Pay (microservice de paiement HUB2) ---
  // Optionnels : l'API démarre sans ; seuls les endpoints SOKA Pay exigent la config.
  SOKA_PAY_BASE_URL: Joi.string().uri().default('http://localhost:3001'),
  SOKA_PAY_API_KEY: Joi.string().allow('').default(''),
  SOKA_PAY_WEBHOOK_SECRET: Joi.string().allow('').default(''),
  SOKA_PAY_CALLBACK_URL: Joi.string().allow('').default(''),

  // --- SMS transactionnel : LeTexto (auth : 1re connexion + mot de passe oublié) ---
  // ENABLED gardé en STRING ('true'/'false') : les providers le lisent en string.
  LETEXTO_API_KEY: Joi.string().allow('').default(''),
  LETEXTO_BASE_URL: Joi.string().uri().default('https://apis.letexto.com/v1'),
  // IGNORÉ depuis le 2026-09-30 : l'expéditeur est FIXÉ à « SOKA CI » (`sms/expediteur-unique.ts`).
  // Toléré sans contrainte pour qu'un `.env` ancien ne bloque pas le démarrage (un avertissement
  // est journalisé s'il porte autre chose, ex. l'ancien « SG-CI »).
  LETEXTO_SENDER: Joi.string().allow('').optional(),
  LETEXTO_ENABLED: Joi.string().valid('true', 'false').default('false'),
  LETEXTO_TIMEOUT_MS: Joi.number().default(8000),

  // --- SMS transactionnel : SMSPro Africa (fournisseur par DÉFAUT) ---
  // Transport validé en direct sur le compte réel : base `/api/v3` + en-tête
  // `Authorization: Bearer <token>` (cf. providers/smspro-sms.provider.ts).
  SMSPRO_API_TOKEN: Joi.string().allow('').default(''),
  SMSPRO_BASE_URL: Joi.string().uri().default('https://app.smspro.africa/api/v3'),
  // IGNORÉ depuis le 2026-09-30, comme LETEXTO_SENDER : l'expéditeur est « SOKA CI » (approuvé
  // côté SMSPro). Toléré sans contrainte (avant : l'ancien 'SGBNDCI').
  SMSPRO_SENDER_ID: Joi.string().allow('').optional(),
  SMSPRO_ENABLED: Joi.string().valid('true', 'false').default('false'),
  SMSPRO_TIMEOUT_MS: Joi.number().default(8000),

  // --- Fournisseur SMS actif ---
  // Défaut de DÉPLOIEMENT. Une ligne `app_settings.sms.active_provider` le
  // surcharge (bascule à chaud) : voir la hiérarchie dans sms/sms.constants.ts.
  SMS_ACTIVE_PROVIDER: Joi.string()
    .valid(...SMS_PROVIDER_NAMES)
    .default(SMS_DEFAULT_ACTIVE_PROVIDER),

  // --- Mode diffusion (les DEUX fournisseurs envoient le même SMS) ---
  // Défaut de DÉPLOIEMENT lui aussi surchargé par `app_settings.sms.broadcast.enabled`.
  SMS_BROADCAST_ENABLED: Joi.string()
    .valid('true', 'false')
    .default(SMS_DEFAULT_BROADCAST_ENABLED ? 'true' : 'false'),
});
