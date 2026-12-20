# Nadir · herramienta de escritura

Herramienta personal para escribir la novela *Nadir*.

**Principio fundacional:** la escritura es mía, de principio a fin. Esta herramienta no escribe: me acompaña.

## Cómo funciona

- Web estática (PWA) servida por GitHub Pages. Sin servidor y sin costes.
- Todo el material vive en Google Drive, en la carpeta `Nadir · Escritura`, como archivos de texto legibles sin la app.
- Primero se guarda en el navegador y después se sube a Drive. Si no hay conexión o caduca la sesión, se sube al reconectar.
- Claude trabaja de noche en diferido: lee lo que hay en Drive y deja archivos nuevos en `claude/`. Ver `PROTOCOLO.md` y `PASADA.md`.

## Estructura en Drive

```
Nadir · Escritura/
  indice.json          partes, orden de capítulos, tramas, tiempos
  capitulos/           c-0001.md …
  versiones/c-0001/    v1_2027-01-14_101500.md …
  notas/bandeja/       lo que entra por «Apuntar»
  notas/capitulos/     notas de trabajo de cada capítulo
  claude/cola.json     tareas pendientes para la noche
  claude/pasadas/      lo que hace Claude cada noche
  claude/propuestas/   correcciones para aceptar o rechazar
  claude/revisiones/   informes de revisión
  personajes/          lo que digo de cada personaje
  notas/estructura.md  notas de estructura
  claude/estructura/   cómo aplicar cada cambio de estructura
```

## Modo demo

`?demo` al final de la dirección: funciona sin Google y guarda solo en el navegador. Sirve para probar la interfaz.

## Fases

- **0 · Base** (v0.1): partes y capítulos, editor, autoguardado, versiones, cabecera con estado, notas, móvil con lectura y «Apuntar».
- **1 · Claude nocturno** (v0.2): cola, clasificación de la bandeja, propuestas de corrección, revisión básica, personajes.
- **2 · Estructura** (v0.3): mapa de tramas, panel de contexto, notas de estructura.
- **3 · Documentación** (v0.4): artículos etiquetados real/inventado, revisión profunda, búsqueda en el cajón de sastre.
