// Configuración de la herramienta. Nada de esto es secreto:
// el ID de cliente de Google es un identificador público.
export const CONFIG = {
  appVersion: '0.6.0',
  clientId: '442770281427-fde4gssi1k69db1mgugp7c132skrgdsi.apps.googleusercontent.com',
  // Acceso completo a Drive: la app necesita ver también los archivos
  // que deje la tarea nocturna de Claude, que no los crea la propia app.
  scope: 'https://www.googleapis.com/auth/drive',
  rootFolderName: 'Nadir · Escritura',
  autosaveMs: 2000,
};
