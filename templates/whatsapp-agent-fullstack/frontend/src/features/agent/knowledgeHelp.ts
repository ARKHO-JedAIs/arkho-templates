import type { FragmentState } from './knowledgeService';
import type { KnowledgeStep, PrimaryKind } from './knowledgeSteps';

/** Help shown in the tooltips of the Conocimiento tab: plain words, one or two sentences. */

export const STEP_HELP: Record<KnowledgeStep, string> = {
  upload:
    'Aquí agregas lo que quieres que el agente sepa: archivos, texto pegado o preguntas frecuentes. Todavía no se usa nada.',
  review:
    'El documento se divide en fragmentos y tú los comparas con el original. Solo apruebas lo que está correcto.',
  publish:
    'Publicar deja los fragmentos aprobados a disposición del agente. Antes de publicar, el agente no sabe nada de ellos.',
  test: 'Escribe lo que preguntaría un cliente y mira qué textos de tus documentos usaría el agente para responder.',
};

export const STATE_HELP: Record<FragmentState, string> = {
  draft: 'Recién creado, todavía sin verificar contra el original.',
  verified:
    'El texto coincide con el original: sus cifras, fechas, correos y nombres están en él. Ya puedes aprobarlo.',
  review: 'Algo no coincide del todo con el original. Léelo y compáralo antes de aprobar.',
  blocked:
    'Tiene un número, correo o enlace que no está en el original. Corrígelo o elimínalo: así no se puede aprobar ni publicar.',
  approved: 'Aprobado por ti y listo para publicar. El agente todavía no lo usa.',
  published: 'El agente ya puede usarlo para responder.',
  retired: 'Lo reemplazó una versión nueva del documento. El agente ya no lo usa.',
};

export const PRIMARY_HELP: Record<PrimaryKind, string> = {
  reading:
    'Se está leyendo el documento para sacarle el texto. Tarda unos segundos y no usa el modelo.',
  reprocess:
    'Lee de nuevo el documento y borra los fragmentos que aún no están publicados. Úsalo si el texto salió mal.',
  process:
    'Abre el documento para elegir de qué secciones generar fragmentos. No se envía nada al modelo hasta que confirmes.',
  approve: 'Aprueba de una vez los fragmentos verificados de este documento.',
  review: 'Abre el documento para revisar los fragmentos que faltan.',
  publish: 'Abre el paso de publicar para que el agente use lo aprobado.',
  test: 'Abre la búsqueda de prueba para ver cómo respondería el agente.',
};

export const HELP = {
  collection:
    'Una colección agrupa documentos por tema, por ejemplo «Políticas» o «Tarifas». Solo sirve para mantenerlos ordenados.',
  mode: 'Literal copia el texto exacto del original y es la opción más segura. Reformateado lo reescribe para ordenarlo, y por eso se verifica con más rigor.',
  tags: 'Palabras sueltas, separadas por coma, que te ayudan a encontrar el documento después. No cambian lo que responde el agente.',
  outline:
    'Es el documento dividido en secciones. No se envía nada al modelo hasta que tú lo pides, y antes de generar los fragmentos ves un costo estimado.',
  processAll:
    'Envía al modelo todas las secciones sin fragmentos para armar fragmentos borrador. Muestra el costo estimado y pide confirmación.',
  processNext:
    'Genera fragmentos solo de las siguientes 5 secciones sin fragmentos. Útil para revisar de a poco.',
  aids: 'Título, resumen, palabras clave y preguntas que ayudan a encontrar el fragmento. No se muestran al cliente: solo sirven para la búsqueda.',
  approveVerified:
    'Aprueba de una vez todos los fragmentos verificados. Los que están por revisar o bloqueados no se aprueban solos.',
  publish:
    'Solo los fragmentos aprobados llegan al agente. Los que sigan por revisar o bloqueados no se publican.',
  unpublish:
    'Saca el documento de la búsqueda: el agente deja de usarlo. Los fragmentos vuelven a Aprobado y puedes publicarlos de nuevo.',
  versions:
    'Cada vez que subes una versión nueva, la anterior se retira. Puedes restaurar una versión retirada si te equivocaste.',
  enable: 'Si lo desactivas, el agente deja de usar este documento, pero no se borra.',
  search:
    'Escribe lo que preguntaría un cliente. Verás qué fragmentos publicados usaría el agente y qué tan parecidos son a la pregunta.',
  score:
    'Mide qué tan parecido es un fragmento a la pregunta, de 0 a 1. Con Amazon Titan es normal que los buenos ronden entre 0,3 y 0,6.',
  quickSearch:
    'Haz una pregunta de prueba sin salir del paso en que estás, para ver qué respondería el agente con lo ya publicado.',
  configuration:
    'Colecciones, ajustes de búsqueda y almacén de vectores. Normalmente no necesitas tocarlos.',
  topK: 'Cuántos fragmentos como máximo recibe el agente para responder cada pregunta. Más fragmentos dan más contexto, pero cuestan más.',
  minScore:
    'Puntaje mínimo: los fragmentos por debajo se descartan. 0,3 es un valor normal; sube si llegan resultados que no tienen que ver.',
  chunkTokens:
    'Largo aproximado de cada fragmento, medido en tokens (trozos de palabras). Más cortos son más precisos; más largos, más completos.',
  citeSources: 'Si está activo, el agente dice de qué documento sale lo que responde.',
  structuringModel:
    'El modelo que ordena los documentos en fragmentos. Cambiarlo requiere desplegar de nuevo.',
  embedding:
    'El modelo que convierte los textos en números para poder buscarlos por significado. Cambiarlo obliga a volver a indexar todo, por eso solo se cambia al desplegar.',
  testConnection:
    'Comprueba que el almacén responde: guarda, lee y borra un dato de prueba. No cambia tu contenido.',
  pgHost: 'Dirección del servidor PostgreSQL, por ejemplo la de tu instancia en AWS.',
  pgPort: 'Puerto de PostgreSQL. Casi siempre es 5432.',
  pgDatabase: 'Nombre de la base donde se guardan los vectores del conocimiento.',
  pgUser: 'Usuario creado solo para esto, con permiso únicamente sobre esa base.',
  pgPassword:
    'Se guarda cifrada y nunca se vuelve a mostrar. Déjala vacía para mantener la actual.',
  pgSsl:
    'Cifra la conexión. «Verificar certificado» además comprueba que el servidor es el correcto. «Sin SSL» es solo para pruebas locales.',
} as const;
