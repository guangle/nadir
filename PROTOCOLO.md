# Protocolo entre la app y Claude (formato 1)

La app y Claude nunca hablan entre sí: se comunican mediante archivos en la carpeta de Drive `Nadir · Escritura`.

**Regla de propiedad.** Cada archivo tiene un único dueño. La app escribe y reescribe sus archivos. Claude **solo crea archivos nuevos** y nunca modifica ni borra nada (el conector de Drive tampoco se lo permite con los archivos de la app). Si Claude necesita «actualizar» algo, deja una versión nueva y la app usa la más reciente.

## Archivos de la app (Claude solo los lee)

| Ruta | Contenido |
| --- | --- |
| `indice.json` | Partes, orden de capítulos, tramas, tiempos y metadatos de cada capítulo (`tramas`: ids, la primera es la principal; `tiempo`; `estado`: borrador, revision o cerrado; `contexto`: {ocurre, desde, hacia, suceder, personajes}) |
| `capitulos/c-0001.md` | Texto del capítulo en Markdown, con cabecera `---` |
| `versiones/c-0001/v3_AAAA-MM-DD_HHMMSS.md` | Instantáneas al «subir versión» |
| `notas/bandeja/AAAA-MM-DD_HHMMSS.md` | Notas de «Apuntar». Cabecera: `fecha`, `origen`, `capitulo` (opcional). Cuerpo: la nota; si hay pasaje seleccionado, línea `> Pasaje seleccionado: …` |
| `notas/capitulos/c-0001.md` | Notas de trabajo del capítulo |
| `personajes/<slug>.md` | Lo que Juan dice de cada personaje. Cabecera: `nombre` |
| `notas/estructura.md` | Notas de estructura de Juan, la más reciente arriba |
| `claude/cola.json` | Tareas pedidas a Claude |
| `claude/resoluciones.json` | Qué cambios propuestos aceptó o rechazó Juan |
| `claude/docs-estado.json` | Estado de cada documento: `uso` (es canon / lo uso) o `descartado` |
| `claude/sugerencias-estado.json` | Sugerencias de documentación aceptadas o rechazadas (`{id: {sugerencia: 'aceptada' \| 'rechazada'}}`) |

### `claude/cola.json`

```json
{ "formato": 1, "tareas": [
  { "id": "t-20261220-101530-ab", "fecha": "2026-12-20 10:15", "tipo": "revision-basica",
    "capitulo": "c-0001", "version": 1, "titulo": "La cena", "detalle": "" }
] }
```

Tipos: `revision-basica` (al subir versión), `revision-profunda` (al cerrar un capítulo), `peticion` (texto libre en `detalle`), `documentacion` (`detalle` y `modo`: `auto`, `real` o `universo`), `sugerir-docs` (`capitulos`: lista de ids; Claude propone temas de documentación), `estructura` (una nota de estructura en `detalle`: cómo aplicarla a lo escrito) y `contexto` (proponer el contexto de `capitulo`).

Una tarea está pendiente mientras ninguna pasada la marque como `hecha`.

## Archivos de Claude (la app solo los lee)

| Ruta | Contenido |
| --- | --- |
| `claude/pasadas/AAAA-MM-DD_HHMM.json` | Resultado de cada pasada nocturna |
| `claude/propuestas/<id>.json` | Cambios propuestos a un capítulo |
| `claude/revisiones/c-0001_v3_AAAA-MM-DD.md` | Informe de revisión básica de una versión |
| `claude/revisiones/c-0001_v3_AAAA-MM-DD_profunda.md` | Informe de revisión profunda (al cerrar) |
| `claude/estructura/AAAA-MM-DD_<slug>.md` | Cómo aplicar una nota de estructura a lo escrito |
| `exportaciones/` | Manuscritos exportados como Google Docs (desde la app o cada domingo por la tarea semanal). Carpeta compartida: cualquiera de los dos crea documentos nuevos |
| `claude/sugerencias-docs/AAAA-MM-DD_<tarea>.json` | Temas de documentación propuestos para unos capítulos: `{id, fecha, capitulos, sugerencias: [{id, titulo, tipo, porque, pedido}]}` |
| `claude/documentacion/<slug>.md` | Documentación: `# Título`, líneas `Tipo: hecho real` o `Tipo: invención del universo`, `Fecha: AAAA-MM-DD` y `Pedido: …`, el texto y, si es real, `## Fuentes` |

### `claude/pasadas/AAAA-MM-DD_HHMM.json`

```json
{
  "formato": 1,
  "fecha": "2026-12-21 02:36",
  "resumen": "Una o dos frases sobre lo hecho esta noche.",
  "tareas": [ { "id": "t-…", "estado": "hecha", "nota": "" } ],
  "bandeja": [
    { "archivo": "2026-12-20_101500.md", "tipo": "frase", "titulo": "…",
      "etiquetas": ["fe", "Cádiz"], "enganches": ["María", "cena de Navidad"], "personaje": "" }
  ],
  "personajes": [
    { "slug": "maria-suarez", "nombre": "María Suárez", "retrato": "Markdown…",
      "avisos": ["Posible incoherencia: …"] }
  ],
  "contextos": [
    { "capitulo": "c-0007", "ocurre": "…", "desde": "…", "hacia": "…", "suceder": "…", "personajes": "…" }
  ]
}
```

- `estado` de tarea: `hecha`, `error` u `omitida` (con `nota`).
- `tipo` de nota: `frase`, `cajon`, `personaje`, `correccion`, `estructura`, `documentacion`, `idea`.
- `personajes` incluye solo los retratos que cambian esa noche. El más reciente de cada `slug` es el vigente.
- `bandeja`: solo notas aún no clasificadas. La clasificación más reciente de cada archivo es la vigente.
- `contextos`: propuestas de contexto de capítulo. La app las muestra al lado de lo que haya escrito Juan, que decide si las usa.

### `claude/propuestas/<id>.json`

```json
{
  "formato": 1, "id": "pr-20261221-c-0001-v1", "fecha": "2026-12-21 02:40",
  "tarea": "t-…", "capitulo": "c-0001", "version": 1, "origen": "revision-basica",
  "cambios": [
    { "id": "1", "antes": "vurro", "despues": "burro", "motivo": "Ortografía",
      "contexto": "un vurro con v" }
  ]
}
```

- `antes` se copia **literalmente** del archivo `.md` del capítulo (incluidas marcas como `*` o `\*`) y debe ser lo bastante largo para aparecer una sola vez. `contexto` es un fragmento algo mayor que contiene `antes`.
- Solo correcciones objetivas (ortografía, tipografía, concordancias, erratas) o las que Juan pidió en una nota. Nunca reescrituras de estilo ni prosa nueva.

## Lo que Claude nunca hace

- Escribir prosa de la novela o continuar capítulos.
- Modificar o borrar archivos.
- Presentar un dato inventado como real.
