.section .text
.global main
main:
  sbi 0x04, 5
  sbi 0x05, 5
1: rjmp 1b
