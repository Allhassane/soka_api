import type { ConfigService } from '@nestjs/config';
import { SMS_SENDER_ID } from 'src/shared/constants/constants';

/**
 * **Le seul expéditeur des SMS de l'application : « SOKA CI »** (`SMS_SENDER_ID`).
 *
 * 🚨 Il n'est plus réglable par le `.env` (2026-09-30). Des SMS partaient encore en « SG-CI »,
 * l'ancien sender toujours VALIDÉ sur le compte LeTexto (avec SGBNDCI, GENETRIX, CIHOSTLAB, BCORP) :
 * le code retombait bien sur « SOKA CI », mais une variable restée à l'ancienne valeur suffisait à
 * le réintroduire, sans aucun signal. `LETEXTO_SENDER`, `SMSPRO_SENDER_ID` et `TEXTO_SENDER` sont
 * donc IGNORÉES ; si l'une porte autre chose, on le dit au démarrage pour qu'elle soit nettoyée.
 */
export function expediteurUnique(
  config: Pick<ConfigService, 'get'>,
  cle: string,
  logger: { warn(message: string): unknown },
): string {
  const configure = (config.get<string>(cle) ?? '').trim();
  if (configure && configure !== SMS_SENDER_ID) {
    logger.warn(
      `[SMS] ${cle}=« ${configure} » IGNORÉ : le seul expéditeur est « ${SMS_SENDER_ID} ».`,
    );
  }
  return SMS_SENDER_ID;
}
