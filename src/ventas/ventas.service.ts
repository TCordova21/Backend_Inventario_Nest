import { Injectable, BadRequestException, NotFoundException, ForbiddenException } from '@nestjs/common';
import { CreateVentaDto, DetalleVentaDto, ProcessDevolucionDto } from './dto/create-venta.dto';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class VentasService {
  constructor(private prisma: PrismaService) { }

  async create(data: CreateVentaDto) {
    const { detalles, usuario_id, sucursal_id } = data;

    if (!detalles.length) {
      throw new BadRequestException('La venta debe contener al menos un producto');
    }

    // Evitar que una misma variante aparezca repetida en la venta.
    const variantesIds = detalles.map(item => item.diseno_color_id);

    if (new Set(variantesIds).size !== variantesIds.length) {
      throw new BadRequestException(
        'No puedes agregar la misma variante más de una vez'
      );
    }

    const sucursal = await this.prisma.sucursales.findUnique({
      where: { id: sucursal_id },
    });

    if (!sucursal) {
      throw new NotFoundException('Sucursal no encontrada');
    }

    return this.prisma.$transaction(async (tx) => {
      let totalVenta = 0;

      type ProductoPreparado = {
        item: DetalleVentaDto;
        variante: {
          id: number;
        };
        diseno: {
          id: number;
          nodo_id: number | null;
          nombre: string;
        };
        inventario: {
          id: number;
        };
        inventarioColor: {
          id: number;
          cantidad: number;
        };
      };

      const productosPreparados: ProductoPreparado[] = [];

      // PASO 1: VALIDAR VARIANTES Y LOCALIZAR INVENTARIO

      for (const item of detalles) {

        const variante = await tx.diseno_color.findUnique({
          where: { id: item.diseno_color_id },
          include: {
            disenos: {
              select: {
                id: true,
                nodo_id: true,
                nombre: true,
              },
            },
          },
        });

        if (!variante || !variante.disenos) {
          throw new NotFoundException(
            `No se encontró la variante ${item.diseno_color_id} o su diseño`
          );
        }

        const diseno = variante.disenos;

        if (!diseno.nodo_id) {
          throw new BadRequestException(
            `El diseño ${diseno.nombre} no tiene una categoría asignada`
          );
        }


        const whereInventario = {
          sucursal_id,
          diseno_id: diseno.id,
          nodo_id: diseno.nodo_id,
        };

        if (sucursal.tipo !== 'MATRIZ' && sucursal.tipo !== 'LOCAL') {
          throw new BadRequestException(
            `Tipo de sucursal no válido: ${sucursal.tipo}`
          );
        }

        const inventario = await tx.inventario.findFirst({
          where: whereInventario,
        });

        if (!inventario) {
          throw new NotFoundException(
            `No existe inventario para ${diseno.nombre} en esta sucursal`
          );
        }

        const inventarioColor = await tx.inventario_color.findUnique({
          where: {
            inventario_id_diseno_color_id: {
              inventario_id: inventario.id,
              diseno_color_id: variante.id,
            },
          },
        });

        if (!inventarioColor) {
          throw new BadRequestException(
            `La variante ${item.diseno_color_id} no tiene inventario registrado en esta sucursal`
          );
        }

        if (
          inventarioColor.cantidad < item.cantidad ||
          inventario.cantidad < item.cantidad
        ) {
          throw new BadRequestException(
            `Stock insuficiente para ${diseno.nombre}. Disponible de la variante: ${inventarioColor.cantidad}`
          );
        }

        totalVenta += item.cantidad * item.precio_unitario;

        productosPreparados.push({
          item,
          variante,
          diseno,
          inventario,
          inventarioColor,
        });
      }

      // PASO 2: CREAR CABECERA DE VENTA

      const venta = await tx.ventas.create({
        data: {
          total: totalVenta,
          sucursal_id,
          usuario_id,
          estado: 'COMPLETADA',
        },
      });

      // PASO 3: REGISTRAR DETALLES, DESCONTAR STOCK Y KARDEX

      for (const producto of productosPreparados) {
        const {
          item,
          variante,
          diseno,
          inventario,
          inventarioColor,
        } = producto;

        // Crear detalle de venta.
        await tx.detalle_ventas.create({
          data: {
            venta_id: venta.id,
            diseno_id: diseno.id,
            nodo_id: diseno.nodo_id!,
            diseno_color_id: variante.id,
            cantidad: item.cantidad,
            precio_unitario: item.precio_unitario,
          },
        });

        // Descontar stock específico de la variante.
        const descuentoVariante = await tx.inventario_color.updateMany({
          where: {
            id: inventarioColor.id,
            cantidad: { gte: item.cantidad },
          },
          data: {
            cantidad: { decrement: item.cantidad },
          },
        });

        if (descuentoVariante.count !== 1) {
          throw new BadRequestException(
            `Stock insuficiente de la variante de ${diseno.nombre}`
          );
        }

        // Descontar inventario general.
        const descuentoGeneral = await tx.inventario.updateMany({
          where: {
            id: inventario.id,
            cantidad: { gte: item.cantidad },
          },
          data: {
            cantidad: { decrement: item.cantidad },
            actualizado_en: new Date(),
          },
        });

        if (descuentoGeneral.count !== 1) {
          throw new BadRequestException(
            `Stock general insuficiente para ${diseno.nombre}`
          );
        }

        // Registrar movimiento general.
        const movimiento = await tx.movimientos_inventario.create({
          data: {
            diseno_id: diseno.id,
            nodo_id: diseno.nodo_id,
            sucursal_origen_id: sucursal_id,
            tipo_movimiento: 'VENTA',
            cantidad: item.cantidad,
            usuario_id,
            referencia: `Venta #${venta.id}`,
            estado: 'COMPLETADO',
          },
        });

        // Registrar movimiento específico de la variante.
        await tx.movimientos_inventario_color.create({
          data: {
            movimiento_id: movimiento.id,
            diseno_color_id: variante.id,
            cantidad: item.cantidad,
          },
        });
      }

      return venta;
    },
  {
    maxWait: 10000,
    timeout: 20000,
  });
  }

  async processDevolucion(
    id: number,
    data: ProcessDevolucionDto,
    user: any
  ) {
    const { items } = data;

    if (!items.length) {
      throw new BadRequestException(
        'Debes seleccionar al menos un producto para devolver'
      );
    }

    // Evitar que un mismo detalle aparezca repetido.
    const detallesIds = items.map(item => item.detalle_venta_id);

    if (new Set(detallesIds).size !== detallesIds.length) {
      throw new BadRequestException(
        'No puedes agregar el mismo producto más de una vez'
      );
    }

    const venta = await this.prisma.ventas.findUnique({
      where: { id },
      include: {
        sucursales: true,
        detalle_ventas: true
      }
    });

    if (!venta) {
      throw new NotFoundException('Venta no encontrada');
    }

    // Validar permisos.
    if (
      user.rol !== 'ADMIN' &&
      venta.sucursal_id !== user.sucursal_id
    ) {
      throw new ForbiddenException(
        'No tienes permiso para devolver esta venta'
      );
    }

    const estadosPermitidos = [
      'COMPLETADA',
      'PARCIALMENTE_DEVUELTA'
    ];

    if (!estadosPermitidos.includes(venta.estado)) {
      throw new BadRequestException(
        `No se puede procesar devolución en estado ${venta.estado}`
      );
    }

    const tipoSucursal = venta.sucursales?.tipo;

    if (
      tipoSucursal !== 'MATRIZ' &&
      tipoSucursal !== 'LOCAL'
    ) {
      throw new BadRequestException(
        'No se pudo determinar el tipo de sucursal'
      );
    }

    return this.prisma.$transaction(async (tx) => {

      // PASO 1: PROCESAR CADA DEVOLUCIÓN

      for (const item of items) {

        if (!Number.isInteger(item.cantidad) || item.cantidad <= 0) {
          throw new BadRequestException(
            'La cantidad a devolver debe ser un entero positivo'
          );
        }

        const detalle = venta.detalle_ventas.find(
          d => d.id === item.detalle_venta_id
        );

        if (!detalle) {
          throw new BadRequestException(
            `El detalle ${item.detalle_venta_id} no pertenece a esta venta`
          );
        }

        // Validar cantidad disponible para devolver.
        const cantidadYaDevuelta = detalle.cantidad_devuelta ?? 0;

        const cantidadDisponible =
          detalle.cantidad - cantidadYaDevuelta;

        if (item.cantidad > cantidadDisponible) {
          throw new BadRequestException(
            `No puedes devolver ${item.cantidad} unidades. ` +
            `Solo quedan ${cantidadDisponible} unidades disponibles para devolver.`
          );
        }

        // Las ventas nuevas siempre deben tener diseño y variante.
        if (!detalle.diseno_id || !detalle.diseno_color_id) {
          throw new BadRequestException(
            `El detalle ${detalle.id} no tiene una variante registrada. ` +
            'No se puede determinar automáticamente qué variante debe recibir la devolución.'
          );
        }

        // PASO 2: LOCALIZAR INVENTARIO GENERAL
        const whereInventario = {
          sucursal_id: venta.sucursal_id,
          diseno_id: detalle.diseno_id,
          nodo_id: detalle.nodo_id
        };

        const inventario = await tx.inventario.findFirst({
          where: whereInventario
        });

        if (!inventario) {
          throw new NotFoundException(
            `No existe inventario para devolver el producto del detalle ${detalle.id}`
          );
        }

        // PASO 3: LOCALIZAR INVENTARIO DE LA VARIANTE

        const inventarioColor = await tx.inventario_color.findUnique({
          where: {
            inventario_id_diseno_color_id: {
              inventario_id: inventario.id,
              diseno_color_id: detalle.diseno_color_id
            }
          },
          include: {
            diseno_color: {
              include: {
                colores: true
              }
            }
          }
        });

        if (!inventarioColor) {
          throw new NotFoundException(
            `No existe inventario para la variante ${detalle.diseno_color_id} en esta sucursal`
          );
        }

        // PASO 4: ACTUALIZAR DETALLE DE VENTA

        const actualizacionDetalle = await tx.detalle_ventas.updateMany({
          where: {
            id: detalle.id,
            cantidad_devuelta: detalle.cantidad_devuelta
          },
          data: {
            cantidad_devuelta: cantidadYaDevuelta + item.cantidad
          }
        });

        if (actualizacionDetalle.count !== 1) {
          throw new BadRequestException(
            'El detalle de venta fue modificado por otra operación. Actualiza la información e intenta nuevamente.'
          );
        }

        // PASO 5: DEVOLVER STOCK DE LA VARIANTE

        await tx.inventario_color.update({
          where: {
            id: inventarioColor.id
          },
          data: {
            cantidad: {
              increment: item.cantidad
            }
          }
        });

        // PASO 6: DEVOLVER STOCK GENERAL

        await tx.inventario.update({
          where: {
            id: inventario.id
          },
          data: {
            cantidad: {
              increment: item.cantidad
            },
            actualizado_en: new Date()
          }
        });

        // PASO 7: REGISTRAR MOVIMIENTO GENERAL

        const movimiento = await tx.movimientos_inventario.create({
          data: {
            diseno_id: detalle.diseno_id,
            nodo_id: detalle.nodo_id,
            sucursal_destino_id: venta.sucursal_id,
            tipo_movimiento: 'DEVOLUCION',
            cantidad: item.cantidad,
            usuario_id: user.id,
            referencia: `Devolución de venta #${venta.id}`,
            estado: 'COMPLETADO'
          }
        });

        // PASO 8: REGISTRAR MOVIMIENTO DE LA VARIANTE

        await tx.movimientos_inventario_color.create({
          data: {
            movimiento_id: movimiento.id,
            diseno_color_id: detalle.diseno_color_id,
            cantidad: item.cantidad
          }
        });
      }

      // PASO 9: RECALCULAR ESTADO DE LA VENTA

      const detallesActualizados = await tx.detalle_ventas.findMany({
        where: {
          venta_id: id
        }
      });

      const totalVendido = detallesActualizados.reduce(
        (acc, d) => acc + d.cantidad,
        0
      );

      const totalDevuelto = detallesActualizados.reduce(
        (acc, d) => acc + (d.cantidad_devuelta ?? 0),
        0
      );

      const nuevoEstadoVenta =
        totalDevuelto === totalVendido
          ? 'DEVUELTA'
          : 'PARCIALMENTE_DEVUELTA';

      return tx.ventas.update({
        where: { id },
        data: {
          estado: nuevoEstadoVenta
        }
      });
    });
  }
  async findOne(id: number, user: any) { // Añadido parámetro user
    const venta = await this.prisma.ventas.findUnique({
      where: { id },
      include: {
        sucursales: true,
        usuarios: {
          select: {
            nombre: true,
            email: true
          }
        },
        detalle_ventas: {
          include: {
            disenos: {
              select: {
                nombre: true,
                codigo: true,
                imagen: true
              }
            },
            nodos: {
              select: {
                nombre: true,
                imagen: true
              }
            },
            diseno_color: {
              include: {
                colores: true
              }
            }
          }
        }
      }
    });


    if (!venta) throw new NotFoundException(`Venta #${id} no encontrada`);

    // Seguridad: El vendedor solo ve sus ventas
    if (user.rol !== 'ADMIN' && venta.sucursal_id !== user.sucursal_id) {
      throw new ForbiddenException('Acceso denegado a esta venta');
    }

    return venta;
  }

  async findAll(user: any, filterSucursalId?: number) { // Añadido parámetro user y filtro opcional
    const { sucursal_id, rol } = user;

    // Si es VENDEDOR, forzamos sucursal. Si es ADMIN, usamos el filtro si existe.
    const targetSucursalId = rol === 'ADMIN' ? filterSucursalId : sucursal_id;

    return this.prisma.ventas.findMany({
      where: {
        sucursal_id: targetSucursalId ? Number(targetSucursalId) : undefined
      },
      orderBy: { fecha: 'desc' },
      include: {
        sucursales: true,
        usuarios: { select: { nombre: true } },

      }
    });
  }
}