import { Injectable, BadRequestException, InternalServerErrorException, Logger, ForbiddenException } from '@nestjs/common';
import { CreateMovimientoDto } from './dto/create-movimiento.dto';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class MovimientosService {
  constructor(private prisma: PrismaService) { }
  private readonly logger = new Logger(MovimientosService.name); // Instancia de Logger


  async create(data: CreateMovimientoDto, user: any) {
    if (
      data.tipo_movimiento === 'AJUSTE' &&
      !['ADMIN', 'PRODUCCION'].includes(user.rol)
    ) {
      throw new ForbiddenException(
        'Solo los administradores y el equipo de producción pueden realizar ajustes de inventario'
      );
    }

    const {
      diseno_id,
      sucursal_origen_id,
      sucursal_destino_id,
      tipo_movimiento,
      cantidad,
      usuario_id,
      referencia,
      observacion,
      colores,
    } = data;

    // 1. Validaciones generales

    if (!diseno_id) {
      throw new BadRequestException(
        'El diseño es obligatorio para registrar un movimiento'
      );
    }

    const esAjuste = tipo_movimiento === 'AJUSTE';

    if (
      !Number.isInteger(cantidad) ||
      (esAjuste ? cantidad < 0 : cantidad <= 0)
    ) {
      throw new BadRequestException(
        esAjuste
          ? 'La cantidad del ajuste debe ser un entero igual o mayor a cero'
          : 'La cantidad no es válida'
      );
    }
    if (!Array.isArray(colores)) {
      throw new BadRequestException(
        'El desglose de colores debe ser un arreglo válido'
      );
    }

    // Validar que no existan colores repetidos.
    const colorIds = colores.map(c => c.diseno_color_id);

    if (new Set(colorIds).size !== colorIds.length) {
      throw new BadRequestException(
        'No se permiten variantes de color repetidas'
      );
    }

    // Validar cantidades individuales.
    for (const color of colores) {
      if (
        !Number.isInteger(color.diseno_color_id) ||
        color.diseno_color_id <= 0 ||
        !Number.isInteger(color.cantidad) ||
        (esAjuste ? color.cantidad < 0 : color.cantidad <= 0)
      ) {
        throw new BadRequestException(
          'Las cantidades e identificadores de color no son válidos'
        );
      }
    }

    // La suma de colores debe coincidir con el movimiento.
    const totalColores = colores.reduce(
      (total, color) => total + color.cantidad,
      0
    );



    // Validar sucursales según el tipo de movimiento.
    if (
      ['TRASLADO', 'RETORNO_MATRIZ', 'VENTA', 'SALIDA', 'AJUSTE']
        .includes(tipo_movimiento) &&
      !sucursal_origen_id
    ) {
      throw new BadRequestException(
        'La sucursal de origen es obligatoria'
      );
    }

    if (
      ['ENTRADA'].includes(tipo_movimiento) &&
      !sucursal_destino_id
    ) {
      throw new BadRequestException(
        'La sucursal de destino es obligatoria'
      );
    }

    // 2. Obtener el nodo real del diseño.

    const diseno = await this.prisma.disenos.findUnique({
      where: { id: diseno_id },
      select: {
        id: true,
        nodo_id: true,
      },
    });

    if (!diseno || !diseno.nodo_id) {
      throw new BadRequestException(
        'El diseño no existe o no tiene un nodo asignado'
      );
    }

    const effectiveNodoId = diseno.nodo_id;

    const requiereConfirmacion =
      tipo_movimiento === 'TRASLADO' ||
      tipo_movimiento === 'RETORNO_MATRIZ';

    const movimientosDeSalida = [
      'TRASLADO',
      'RETORNO_MATRIZ',
      'VENTA',
      'SALIDA',
    ];

    try {
      return await this.prisma.$transaction(async (tx) => {



        // 3. Consultar las variantes configuradas para el diseño.

        const variantesDelDiseno = await tx.diseno_color.findMany({
          where: {
            diseno_id,
          },
          select: {
            id: true,
          },
        });

        const tieneVariantes = variantesDelDiseno.length > 0;

        // Validar que las variantes enviadas pertenezcan al diseño.

        const variantesValidas = await tx.diseno_color.findMany({
          where: {
            id: { in: colorIds },
            diseno_id,
          },
          select: {
            id: true,
          },
        });

        if (variantesValidas.length !== colorIds.length) {
          throw new BadRequestException(
            'Una o más variantes de color no pertenecen al diseño seleccionado'
          );
        }

        // En los ajustes se permite enviar únicamente las variantes
        // que necesitan modificarse.
        // Las variantes omitidas se establecerán automáticamente en cero.

        if (tieneVariantes && colores.length === 0) {
          if (!esAjuste || cantidad !== 0) {
            throw new BadRequestException(
              'Este diseño tiene variantes de color. Debe especificar las cantidades por variante'
            );
          }
        }

        // Si el diseño no tiene variantes, no permitir colores inexistentes.

        if (!tieneVariantes && colores.length > 0) {
          throw new BadRequestException(
            'Este diseño no tiene variantes de color configuradas'
          );
        }

        // Cuando existen variantes, la suma debe coincidir con el total.

        if (tieneVariantes) {
          const totalColores = colores.reduce(
            (total, color) => total + color.cantidad,
            0
          );

          if (totalColores !== cantidad) {
            throw new BadRequestException(
              `La suma de las cantidades por color (${totalColores}) debe coincidir con la cantidad total (${cantidad})`
            );
          }
        }

        // 4. Obtener inventario de origen cuando corresponda.

        let invOrigen: any = null;

        if (
          sucursal_origen_id &&
          movimientosDeSalida.includes(tipo_movimiento)
        ) {
          invOrigen = await tx.inventario.findFirst({
            where: {
              sucursal_id: sucursal_origen_id,
              nodo_id: effectiveNodoId,
              diseno_id,
            },
          });

          if (!invOrigen || invOrigen.cantidad < cantidad) {
            throw new BadRequestException(
              `Stock insuficiente en origen. Disponible: ${invOrigen?.cantidad || 0}`
            );
          }

          // Consultar existencias por color.

          const inventarioColores = await tx.inventario_color.findMany({
            where: {
              inventario_id: invOrigen.id,
              diseno_color_id: { in: colorIds },
            },
          });

          for (const color of colores) {
            const stockColor = inventarioColores.find(
              item => item.diseno_color_id === color.diseno_color_id
            );

            if (!stockColor || stockColor.cantidad < color.cantidad) {
              throw new BadRequestException(
                `Stock insuficiente para la variante de color ID ${color.diseno_color_id}. Disponible: ${stockColor?.cantidad || 0}`
              );
            }
          }

          // Descontar inventario total.

          await tx.inventario.update({
            where: { id: invOrigen.id },
            data: {
              cantidad: { decrement: cantidad },
              actualizado_en: new Date(),
            },
          });

          // Descontar inventario de cada color.

          for (const color of colores) {
            await tx.inventario_color.update({
              where: {
                inventario_id_diseno_color_id: {
                  inventario_id: invOrigen.id,
                  diseno_color_id: color.diseno_color_id,
                },
              },
              data: {
                cantidad: { decrement: color.cantidad },
              },
            });
          }
        }

        // 5. AJUSTE: establecer cantidades absolutas.

        let stockAnteriorParaAjuste: number | null = null;

        if (tipo_movimiento === 'AJUSTE') {

          const invAjuste = await tx.inventario.findFirst({
            where: {
              sucursal_id: sucursal_origen_id,
              nodo_id: effectiveNodoId,
              diseno_id,
            },
          });

          stockAnteriorParaAjuste = invAjuste
            ? Number(invAjuste.cantidad)
            : 0;

          let inventarioId: number;

          if (invAjuste) {
            inventarioId = invAjuste.id;

            await tx.inventario.update({
              where: { id: inventarioId },
              data: {
                cantidad,
                actualizado_en: new Date(),
              },
            });
          } else {
            const nuevoInventario = await tx.inventario.create({
              data: {
                sucursal_id: sucursal_origen_id!,
                nodo_id: effectiveNodoId,
                diseno_id,
                cantidad,
              },
            });

            inventarioId = nuevoInventario.id;
          }

          // Sincronizar todas las variantes del diseño con el ajuste.

          for (const variante of variantesDelDiseno) {
            const colorSolicitado = colores.find(
              color => color.diseno_color_id === variante.id
            );

            const cantidadFinal = colorSolicitado?.cantidad ?? 0;

            await tx.inventario_color.upsert({
              where: {
                inventario_id_diseno_color_id: {
                  inventario_id: inventarioId,
                  diseno_color_id: variante.id,
                },
              },
              create: {
                inventario_id: inventarioId,
                diseno_color_id: variante.id,
                cantidad: cantidadFinal,
              },
              update: {
                cantidad: cantidadFinal,
              },
            });
          }
        }

        // 6. ENTRADA: incrementar inventario de destino.

        else if (
          sucursal_destino_id &&
          !requiereConfirmacion
        ) {

          const searchParamsDestino = {
            sucursal_id: sucursal_destino_id,
            nodo_id: effectiveNodoId,
            diseno_id,
          };

          const invDestino = await tx.inventario.findFirst({
            where: searchParamsDestino,
          });

          let inventarioId: number;

          if (invDestino) {
            inventarioId = invDestino.id;

            await tx.inventario.update({
              where: { id: inventarioId },
              data: {
                cantidad: { increment: cantidad },
                actualizado_en: new Date(),
              },
            });
          } else {
            const nuevoInventario = await tx.inventario.create({
              data: {
                ...searchParamsDestino,
                cantidad,
              },
            });

            inventarioId = nuevoInventario.id;
          }

          // Incrementar existencias de cada color.

          for (const color of colores) {
            await tx.inventario_color.upsert({
              where: {
                inventario_id_diseno_color_id: {
                  inventario_id: inventarioId,
                  diseno_color_id: color.diseno_color_id,
                },
              },
              create: {
                inventario_id: inventarioId,
                diseno_color_id: color.diseno_color_id,
                cantidad: color.cantidad,
              },
              update: {
                cantidad: { increment: color.cantidad },
              },
            });
          }
        }

        // 7. Registrar movimiento principal.

        const nuevoEstado = requiereConfirmacion
          ? 'PENDIENTE'
          : 'COMPLETADO';

        const movimiento = await tx.movimientos_inventario.create({
          data: {
            diseno_id,
            nodo_id: effectiveNodoId,
            sucursal_origen_id,
            sucursal_destino_id:
              tipo_movimiento === 'AJUSTE'
                ? sucursal_origen_id
                : sucursal_destino_id,
            tipo_movimiento,
            cantidad,
            usuario_id,
            referencia,
            observacion,
            estado: nuevoEstado,
            fecha: new Date(),
            cantidad_confirmada:
              tipo_movimiento === 'AJUSTE'
                ? stockAnteriorParaAjuste
                : null,
            fecha_confirmacion:
              tipo_movimiento === 'AJUSTE'
                ? new Date()
                : null,
          },
        });

        // 8. Registrar el desglose de colores del movimiento.

        // 8. Registrar el desglose de colores del movimiento.

        // El historial solo registra cantidades mayores a cero.
        // Las cantidades cero sí se conservan en inventario_color.
        const coloresParaRegistrar = colores.filter(
          color => color.cantidad > 0
        );

        if (coloresParaRegistrar.length > 0) {
          await tx.movimientos_inventario_color.createMany({
            data: coloresParaRegistrar.map(color => ({
              movimiento_id: movimiento.id,
              diseno_color_id: color.diseno_color_id,
              cantidad: color.cantidad,
            })),
          });
        }

        return movimiento;

      }, {
        maxWait: 5000,
        timeout: 15000,
      });

    } catch (error: any) {
      if (
        error instanceof BadRequestException ||
        error instanceof ForbiddenException
      ) {
        throw error;
      }

      this.logger.error(
        'Error al registrar movimiento',
        error.stack
      );

      throw new InternalServerErrorException(
        error.message || 'Error en el proceso de inventario'
      );
    }
  }

  async confirmarMovimiento(id: number, data: any) {
    this.logger.log(`Iniciando confirmación para ID: ${id}`);

    const usuarioConfirmacionId = Number(data.usuario_confirmacion_id);
    const coloresConfirmados = data.colores_confirmados;

    if (!Number.isInteger(usuarioConfirmacionId) || usuarioConfirmacionId <= 0) {
      throw new BadRequestException(
        'El ID del usuario de confirmación es requerido'
      );
    }

    if (!Array.isArray(coloresConfirmados) || coloresConfirmados.length === 0) {
      throw new BadRequestException(
        'Debe especificar las cantidades recibidas por color'
      );
    }

    // Validar identificadores, cantidades y colores repetidos.
    const colorIds = coloresConfirmados.map(
      color => Number(color.diseno_color_id)
    );

    if (new Set(colorIds).size !== colorIds.length) {
      throw new BadRequestException(
        'No se permiten variantes de color repetidas'
      );
    }

    for (const color of coloresConfirmados) {
      if (
        !Number.isInteger(Number(color.diseno_color_id)) ||
        Number(color.diseno_color_id) <= 0 ||
        !Number.isInteger(Number(color.cantidad)) ||
        Number(color.cantidad) <= 0
      ) {
        throw new BadRequestException(
          'Las cantidades e identificadores de color no son válidos'
        );
      }
    }

    const totalConfirmado = coloresConfirmados.reduce(
      (total, color) => total + Number(color.cantidad),
      0
    );

    // Si el frontend sigue enviando cantidad_confirmada,
    // debe coincidir con la suma de las cantidades por color.
    if (
      data.cantidad_confirmada !== undefined &&
      Number(data.cantidad_confirmada) !== totalConfirmado
    ) {
      throw new BadRequestException(
        'La cantidad confirmada no coincide con el desglose por colores'
      );
    }

    if (totalConfirmado <= 0) {
      throw new BadRequestException(
        'La cantidad confirmada debe ser mayor que cero'
      );
    }

    return await this.prisma.$transaction(async (tx) => {

      // PASO A: OBTENER MOVIMIENTO Y SUS VARIANTES.

      const movimiento = await tx.movimientos_inventario.findUnique({
        where: { id },
        include: {
          disenos: true,
          movimientos_inventario_color: true,
        },
      });

      if (!movimiento || movimiento.estado !== 'PENDIENTE') {
        throw new BadRequestException(
          'El movimiento no existe o ya ha sido procesado'
        );
      }

      // PASO B: VALIDACIONES DEL MOVIMIENTO.

      if (!movimiento.diseno_id || !movimiento.disenos) {
        throw new BadRequestException(
          'El movimiento no tiene un diseño asociado'
        );
      }

      if (!movimiento.disenos.nodo_id) {
        throw new BadRequestException(
          'El diseño no tiene un nodo asignado'
        );
      }

      if (!movimiento.sucursal_destino_id) {
        throw new BadRequestException(
          'El movimiento no tiene una sucursal de destino'
        );
      }

      if (totalConfirmado > movimiento.cantidad) {
        throw new BadRequestException(
          `La cantidad confirmada no puede superar la cantidad del movimiento (${movimiento.cantidad})`
        );
      }

      if (movimiento.movimientos_inventario_color.length === 0) {
        throw new BadRequestException(
          'El movimiento no tiene un desglose de colores registrado'
        );
      }

      // PASO C: VALIDAR LAS CANTIDADES SOLICITADAS POR COLOR.

      const variantesMovimiento = movimiento.movimientos_inventario_color;

      const totalSolicitado = variantesMovimiento.reduce(
        (total, color) => total + color.cantidad,
        0
      );

      if (totalSolicitado !== movimiento.cantidad) {
        throw new BadRequestException(
          'El desglose de colores del movimiento no coincide con su cantidad total'
        );
      }

      for (const color of coloresConfirmados) {
        const varianteSolicitada = variantesMovimiento.find(
          item => item.diseno_color_id === Number(color.diseno_color_id)
        );

        if (!varianteSolicitada) {
          throw new BadRequestException(
            `La variante de color ID ${color.diseno_color_id} no pertenece a este movimiento`
          );
        }

        if (Number(color.cantidad) > varianteSolicitada.cantidad) {
          throw new BadRequestException(
            `La cantidad confirmada del color ID ${color.diseno_color_id} supera la cantidad solicitada (${varianteSolicitada.cantidad})`
          );
        }
      }

      // PASO D: IDENTIFICAR INVENTARIO DESTINO.

      const targetDisenoId = movimiento.diseno_id;
      const targetNodoId = movimiento.disenos.nodo_id;
      const sucursalDestinoId = movimiento.sucursal_destino_id;

      const invDestino = await tx.inventario.findFirst({
        where: {
          sucursal_id: sucursalDestinoId,
          diseno_id: targetDisenoId,
          nodo_id: targetNodoId,
        },
      });

      let inventarioId: number;

      if (invDestino) {
        inventarioId = invDestino.id;

        await tx.inventario.update({
          where: { id: inventarioId },
          data: {
            cantidad: {
              increment: totalConfirmado,
            },
            actualizado_en: new Date(),
          },
        });
      } else {
        const nuevoInventario = await tx.inventario.create({
          data: {
            sucursal_id: sucursalDestinoId,
            diseno_id: targetDisenoId,
            nodo_id: targetNodoId,
            cantidad: totalConfirmado,
          },
        });

        inventarioId = nuevoInventario.id;
      }

      // PASO E: INCREMENTAR INVENTARIO POR COLOR.

      for (const color of coloresConfirmados) {
        await tx.inventario_color.upsert({
          where: {
            inventario_id_diseno_color_id: {
              inventario_id: inventarioId,
              diseno_color_id: Number(color.diseno_color_id),
            },
          },
          create: {
            inventario_id: inventarioId,
            diseno_color_id: Number(color.diseno_color_id),
            cantidad: Number(color.cantidad),
          },
          update: {
            cantidad: {
              increment: Number(color.cantidad),
            },
          },
        });
      }

      // PASO F: ACTUALIZAR EL DESGLOSE DEL MOVIMIENTO.

      for (const variante of variantesMovimiento) {
        const colorRecibido = coloresConfirmados.find(
          color =>
            Number(color.diseno_color_id) === variante.diseno_color_id
        );

        await tx.movimientos_inventario_color.update({
          where: { id: variante.id },
          data: {
            cantidad_confirmada: colorRecibido
              ? Number(colorRecibido.cantidad)
              : 0,
          },
        });
      }

      // PASO G: ACTUALIZAR MOVIMIENTO PRINCIPAL.

      const movimientoActualizado =
        await tx.movimientos_inventario.update({
          where: { id },
          data: {
            estado: 'COMPLETADO',
            cantidad_confirmada: totalConfirmado,
            fecha_confirmacion: new Date(),
            usuario_confirmacion_id: usuarioConfirmacionId,
          },
          include: {
            movimientos_inventario_color: true,
          },
        });

      this.logger.log(
        `Movimiento ${id} confirmado. Diseño: ${targetDisenoId}, cantidad: ${totalConfirmado}`
      );

      return movimientoActualizado;
    }, {
      maxWait: 5000,
      timeout: 15000,
    });
  }

  // --- MÉTODOS DE APOYO ---

  private async findNodoRaizWithTx(tx: any, nodoId: number): Promise<number> {
    let currentNodo = await tx.nodos.findUnique({
      where: { id: nodoId },
      select: { id: true, padre_id: true }
    });
    while (currentNodo && currentNodo.padre_id) {
      const padre = await tx.nodos.findUnique({
        where: { id: currentNodo.padre_id },
        select: { id: true, padre_id: true }
      });
      if (!padre) break;
      currentNodo = padre;
    }
    return currentNodo!.id;
  }

  // ... (Resto de métodos findPendientesBySucursal, findAll, findOne se mantienen igual)
  async findPendientesBySucursal(sucursalId: number) {
    return await this.prisma.movimientos_inventario.findMany({
      where: { sucursal_destino_id: sucursalId, estado: 'PENDIENTE' },
      include: {
        disenos: { select: { nombre: true, codigo: true } },
        sucursales_movimientos_inventario_sucursal_origen_idTosucursales: { select: { nombre: true } },
        usuarios: { select: { nombre: true } }

      },
      orderBy: { fecha: 'desc' }
    });
  }
  async getAllPendientes() {
    return this.prisma.movimientos_inventario.findMany({
      where: { estado: 'PENDIENTE' },
      include: {
        disenos: { select: { id: true, nombre: true, imagen: true } },
        nodos: { select: { id: true, nombre: true } },
        sucursales_movimientos_inventario_sucursal_origen_idTosucursales: {
          select: { nombre: true }
        },
        sucursales_movimientos_inventario_sucursal_destino_idTosucursales: {
          select: { nombre: true }
        },
      },
      orderBy: { fecha: 'desc' },
    })
  }
  // movimientos.service.ts

  async findAll(user: any, filters: { tipo?: string; desde?: string; hasta?: string; sucursal_id?: number }) {
    const { sucursal_id: userSucursalId, rol } = user;
    const { tipo, desde, hasta, sucursal_id: filterSucursalId } = filters;

    // Definimos qué sucursal filtrar
    // 1. Si es VENDEDOR, ignoramos cualquier filtro externo y forzamos su propia sucursal.
    // 2. Si es ADMIN, usamos el filtro de sucursal que venga por parámetro (si existe).
    const targetSucursalId = rol === 'ADMIN' ? filterSucursalId : userSucursalId;

    const where: any = {
      tipo_movimiento: tipo,
      fecha: (desde || hasta) ? {
        gte: desde ? new Date(desde) : undefined,
        lte: hasta ? new Date(hasta) : undefined,
      } : undefined,
    };

    // Si hay una sucursal objetivo (porque es Vendedor o porque el Admin filtró una)
    // Aplicamos el OR para ver movimientos de salida O de entrada de esa sucursal
    if (targetSucursalId) {
      where.OR = [
        { sucursal_origen_id: Number(targetSucursalId) },
        { sucursal_destino_id: Number(targetSucursalId) }
      ];
    }

    return await this.prisma.movimientos_inventario.findMany({
      where,
      include: {
        disenos: { select: { nombre: true, codigo: true, imagen: true } },
        nodos: { select: { nombre: true, imagen: true } },
        sucursales_movimientos_inventario_sucursal_origen_idTosucursales: { select: { nombre: true } },
        sucursales_movimientos_inventario_sucursal_destino_idTosucursales: { select: { nombre: true } },
        usuarios: { select: { nombre: true } },
        usuarios_movimientos_inventario_usuario_confirmacion_idTousuarios: { select: { nombre: true } },
        movimientos_inventario_color: {
          include: {
            diseno_color: {
              include: {
                colores: true
              }
            }
          }
        }
      },
      orderBy: { fecha: 'desc' },
    });
  }
  async findOne(id: number) {
    const movimiento = await this.prisma.movimientos_inventario.findUnique({
      where: { id },
      include: {
        disenos: { select: { nombre: true, codigo: true } },
        nodos: { select: { nombre: true } },
        sucursales_movimientos_inventario_sucursal_origen_idTosucursales: { select: { nombre: true, tipo: true } },
        sucursales_movimientos_inventario_sucursal_destino_idTosucursales: { select: { nombre: true, tipo: true } },
        usuarios: { select: { nombre: true, apellido: true, email: true } },

      }
    });
    if (!movimiento) throw new BadRequestException('El movimiento solicitado no existe');
    return movimiento;
  }
}