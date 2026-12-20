// Notifiche "tocca a te".
// - Con l'app aperta (anche in sottofondo per poco) arrivano dal WebSocket: mostriamo una notifica locale e vibriamo.
// - Con l'app chiusa servono le notifiche push di Expo: funzionano in una "development build" o nell'app
//   pubblicata (serve il projectId di EAS); in Expo Go su Android Expo non le consegna più, e qui lo ignoriamo.
import Constants, { ExecutionEnvironment } from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { AppState, Platform, Vibration } from "react-native";
import type { Api } from "./api";

let ready = false;

/** Da chiamare una volta all'avvio: come mostrare le notifiche quando l'app è aperta. */
export function setupNotifications() {
  if (ready || Platform.OS === "web") return;
  ready = true;
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
  if (Platform.OS === "android") {
    Notifications.setNotificationChannelAsync("turni", {
      name: "Turni di gioco",
      importance: Notifications.AndroidImportance.HIGH,
      vibrationPattern: [0, 250, 150, 250],
    }).catch(() => {});
  }
}

async function askPermission(): Promise<boolean> {
  const current = await Notifications.getPermissionsAsync();
  if (current.granted) return true;
  const asked = await Notifications.requestPermissionsAsync();
  return asked.granted;
}

/**
 * Chiede il permesso e, se possibile, registra il token push sul server.
 * Restituisce una frase da mostrare all'utente su cosa funziona.
 */
export async function enablePush(api: Api): Promise<string> {
  if (Platform.OS === "web") return "Sul web le notifiche arrivano solo con la pagina aperta.";
  setupNotifications();
  if (!(await askPermission())) return "Notifiche non permesse: puoi attivarle dalle impostazioni del telefono.";
  const projectId: string | undefined =
    (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId ?? Constants.easConfig?.projectId;
  const inExpoGo = Constants.executionEnvironment === ExecutionEnvironment.StoreClient;
  if (!Device.isDevice) return "Avvisi attivi con l'app aperta (l'emulatore non riceve notifiche push).";
  if (!projectId || (inExpoGo && Platform.OS === "android")) {
    return "Avvisi attivi con l'app aperta. Per riceverli ad app chiusa serve una development build (vedi mobile/README.md).";
  }
  try {
    const { data } = await Notifications.getExpoPushTokenAsync({ projectId });
    await api.registerPushToken(data);
    return "Notifiche attive: ti avviso quando tocca a te, anche ad app chiusa.";
  } catch {
    return "Avvisi attivi con l'app aperta; il token push non è disponibile su questo telefono.";
  }
}

/** Avviso arrivato dal WebSocket: vibrazione e, se l'app non è in primo piano, notifica locale. */
export function showLocalNotice(title: string, body: string) {
  if (Platform.OS === "web") return;
  Vibration.vibrate([0, 200, 120, 200]);
  if (AppState.currentState !== "active") {
    Notifications.scheduleNotificationAsync({ content: { title, body, sound: true }, trigger: null }).catch(() => {});
  }
}
