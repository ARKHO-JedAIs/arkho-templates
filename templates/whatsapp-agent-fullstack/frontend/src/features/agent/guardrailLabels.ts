import type { ContentFilterKey, PiiAction, PiiType } from './guardrailsService';

export const FILTERS: { id: ContentFilterKey; label: string; hint: string }[] = [
  { id: 'hate', label: 'Odio', hint: 'Mensajes que atacan a personas por quiénes son.' },
  { id: 'insults', label: 'Insultos y groserías', hint: 'Lenguaje ofensivo o humillante.' },
  { id: 'sexual', label: 'Contenido sexual', hint: 'Pedidos o menciones de contenido sexual.' },
  { id: 'violence', label: 'Violencia', hint: 'Amenazas y descripciones de violencia.' },
  {
    id: 'misconduct',
    label: 'Conducta indebida',
    hint: 'Pedidos de ayuda para delitos o fraudes.',
  },
  {
    id: 'promptAttack',
    label: 'Ataques al prompt',
    hint: 'Intentos de saltarse las instrucciones del agente. Solo se revisa lo que escribe la persona.',
  },
];

export const PII: { id: PiiType; label: string }[] = [
  { id: 'NAME', label: 'Nombre' },
  { id: 'EMAIL', label: 'Correo' },
  { id: 'PHONE', label: 'Teléfono' },
  { id: 'ADDRESS', label: 'Dirección' },
  { id: 'AGE', label: 'Edad' },
  { id: 'USERNAME', label: 'Nombre de usuario' },
  { id: 'PASSWORD', label: 'Contraseña' },
  { id: 'PIN', label: 'PIN' },
  { id: 'DRIVER_ID', label: 'Licencia de conducir' },
  { id: 'LICENSE_PLATE', label: 'Patente del vehículo' },
  { id: 'VEHICLE_IDENTIFICATION_NUMBER', label: 'Número de chasis (VIN)' },
  { id: 'CREDIT_DEBIT_CARD_NUMBER', label: 'Número de tarjeta' },
  { id: 'CREDIT_DEBIT_CARD_CVV', label: 'Código de seguridad de la tarjeta (CVV)' },
  { id: 'CREDIT_DEBIT_CARD_EXPIRY', label: 'Vencimiento de la tarjeta' },
  { id: 'INTERNATIONAL_BANK_ACCOUNT_NUMBER', label: 'Cuenta bancaria internacional (IBAN)' },
  { id: 'SWIFT_CODE', label: 'Código SWIFT' },
  { id: 'IP_ADDRESS', label: 'Dirección IP' },
  { id: 'MAC_ADDRESS', label: 'Dirección MAC' },
  { id: 'URL', label: 'Enlace (URL)' },
  { id: 'AWS_ACCESS_KEY', label: 'Clave de acceso de AWS' },
  { id: 'AWS_SECRET_KEY', label: 'Clave secreta de AWS' },
];

export const PII_ACTIONS: { id: PiiAction; label: string }[] = [
  { id: 'OFF', label: 'No hacer nada' },
  { id: 'ANONYMIZE', label: 'Ocultar el dato' },
  { id: 'BLOCK', label: 'Bloquear el mensaje' },
];
