#include <stdio.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
void app_main(void) {
  for (;;) {
    puts("SB_UART_OK");
    fflush(stdout);
    vTaskDelay(pdMS_TO_TICKS(100));
  }
}
