export function isNetworkFailure(error:unknown){
  return error instanceof Error&&(error.name==='TimeoutError'||error.name==='AbortError'||error instanceof TypeError&&/fetch|network|load failed/i.test(error.message));
}
export function requestErrorMessage(error:unknown,readOnly=true):string{
  if(error instanceof Error&&(error.name==='TimeoutError'||error.name==='AbortError'||/signal timed out/i.test(error.message)))return readOnly?'La consulta tardó demasiado. Se volverá a intentar automáticamente.':'El servicio tardó demasiado en responder. Comprueba el estado del robot antes de repetir la acción.';
  if(isNetworkFailure(error))return readOnly?'No se pudo conectar con el servicio. Revisa que siga encendido.':'Se perdió la conexión con el servicio. Comprueba el estado del robot antes de repetir la acción.';
  return error instanceof Error?error.message:'No se pudo completar la solicitud';
}
